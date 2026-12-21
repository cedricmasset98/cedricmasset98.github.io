// Two-player link for the globe game. This file knows nothing about the game itself.
// 1. Direct route: browser to browser (WebRTC, through PeerJS, whose free server only introduces them to each other).
// 2. Relay route, when the direct one fails (typically Wi-Fi <-> mobile data): encrypted messages passed on by public
//    MQTT brokers. Both brokers are used at once, so that one of them being down does not matter.
// The host listens on both routes all the time; the guest tries them in turn until one works.
window.DuoLink = (() => {
  const PREFIX = 'cm-globe-', TICK = 4000, MAX_MISSED = 3, DIRECT_MS = 6000, RELAY_MS = 10000;
  const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  let lib = null;
  function loadLib(){ // only fetched when someone actually plays with a friend
    return lib || (lib = new Promise((ok, ko) => {
      const s = document.createElement('script');
      s.src = 'peerjs.min.js'; s.onload = ok;
      s.onerror = () => { lib = null; s.remove(); ko(new Error('lib')); };
      document.head.appendChild(s);
    }));
  }
  const enc = new TextEncoder(), dec = new TextDecoder();
  const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), v => v.toString(16).padStart(2, '0')).join('');

  // ---------- one connection to an MQTT 3.1.1 broker (the few packets needed, quality of service 0) ----------
  function broker(url, sub, onData, onReady){
    let ws = null, ready = false, dead = false, buf = new Uint8Array(0), timer = 0, heard = 0;
    const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
    const packet = (type, body) => {
      const len = []; let n = body.length;
      do { let d = n % 128; n = n >> 7; if (n) d |= 128; len.push(d); } while (n);
      const p = new Uint8Array(1 + len.length + body.length); p[0] = type; p.set(len, 1); p.set(body, 1 + len.length);
      return p;
    };
    function start(){
      clearTimeout(timer); if (dead) return;
      ready = false; buf = new Uint8Array(0); heard = Date.now();
      let w; try { w = ws = new WebSocket(url, 'mqtt'); } catch(e){ timer = setTimeout(start, 8000); return; }
      w.binaryType = 'arraybuffer';
      w.onopen = () => { if (w === ws) w.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 45, ...str('cmg' + rid(8))])); };
      w.onmessage = e => { if (w === ws) feed(new Uint8Array(e.data)); };
      w.onclose = () => { if (w !== ws) return; ws = null; ready = false; timer = setTimeout(start, 4000); };
    }
    function feed(chunk){
      heard = Date.now();
      const all = new Uint8Array(buf.length + chunk.length); all.set(buf); all.set(chunk, buf.length); buf = all;
      for (;;){
        let len = 0, mul = 1, i = 1, b;
        do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128 && i < 5);
        if (buf.length < i + len) return;
        const type = buf[0] >> 4, body = buf.slice(i, i + len); buf = buf.slice(i + len);
        if (type === 2){ if (body[1] === 0) ws.send(packet(0x82, [0, 1, ...str(sub), 0])); else ws.close(); }
        else if (type === 9){ ready = true; onReady(); }
        else if (type === 3) onData(body.slice(2 + (body[0] << 8 | body[1])));
      }
    }
    const alive = setInterval(() => {
      if (ws && Date.now() - heard > 45000) return restart();
      if (ready) try { ws.send(packet(0xC0, [])); } catch(e){}
    }, 18000);
    function restart(){ const w = ws; ws = null; if (w) try { w.close(); } catch(e){} start(); }
    start();
    return {
      ready: () => ready, restart,
      publish(topic, data){ if (!ready || ws.readyState !== 1) return false; ws.send(packet(0x30, [...str(topic), ...data])); return true; },
      stop(){ dead = true; clearTimeout(timer); clearInterval(alive); const w = ws; ws = null; if (w) setTimeout(() => { try { w.close(); } catch(e){} }, 300); }
    };
  }

  // ---------- relay: virtual connections over the brokers, with the same small interface as PeerJS's ----------
  function openRelay(host, room, onConn){
    const sessions = new Map(); let brokers = [], base = '', key = null, stopped = false, waiting = [];
    let outQ = Promise.resolve(), inQ = Promise.resolve();
    const sha = s => crypto.subtle.digest('SHA-256', enc.encode(s));
    const up = () => brokers.some(b => b.ready());
    (async () => { // topic and key both come from the room code, which only the two players have
      base = 'cmg/' + Array.from(new Uint8Array(await sha('cm-globe-topic|' + room)), v => v.toString(16).padStart(2, '0')).join('').slice(0, 40);
      key = await crypto.subtle.importKey('raw', await sha('cm-globe-key|' + room), 'AES-GCM', false, ['encrypt', 'decrypt']);
      if (stopped) return;
      brokers = BROKERS.map(u => broker(u, base + (host ? '/h' : '/g'), d => { inQ = inQ.then(() => take(d)); }, () => {
        const w = waiting; waiting = []; w.forEach(put);
        sessions.forEach(c => c.ready && c.ready());
      }));
    })();
    function put(d){ let sent = false; brokers.forEach(b => { if (b.publish(base + (host ? '/g' : '/h'), d)) sent = true; }); if (!sent && waiting.length < 20) waiting.push(d); }
    function post(i, n, m){
      outQ = outQ.then(async () => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify({ i, n, m }))));
        const d = new Uint8Array(12 + c.length); d.set(iv); d.set(c, 12); put(d);
      }).catch(() => {});
    }
    async function take(d){
      let x; try { x = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.slice(0, 12) }, key, d.slice(12)))); } catch(e){ return; }
      if (stopped || !x || typeof x.i !== 'string' || !x.m) return;
      let c = sessions.get(x.i);
      if (!c){
        if (!host || x.m.k === 'end') return;
        if (x.m.k !== 'hello') return post(x.i, Date.now(), { k: 'end' }); // the host was reloaded: tell the guest to call again
        c = make(x.i); onConn(c);
      }
      if (x.n <= c.last) return; c.last = x.n;                             // the same message came through the other broker
      if (x.m.k === 'end'){ sessions.delete(x.i); c.open = false; c.fire('close'); } else c.fire('data', x.m);
    }
    function make(i){
      const on = {}; let n = Date.now();
      const c = {
        relay: true, open: true, last: 0,
        on: (e, f) => { (on[e] = on[e] || []).push(f); }, fire: (e, v) => (on[e] || []).forEach(f => f(v)),
        send: m => { if (c.open) post(i, ++n, m); },
        close: () => { if (!c.open) return; post(i, ++n, { k: 'end' }); c.open = false; sessions.delete(i); }
      };
      sessions.set(i, c); return c;
    }
    return {
      up, refresh: () => brokers.forEach(b => b.restart()),
      dial(){ const c = make(rid(8)); c.ready = () => c.fire('open'); if (up()) setTimeout(c.ready, 0); return c; },
      stop(){ outQ.then(() => { stopped = true; brokers.forEach(b => b.stop()); brokers = []; }); }
    };
  }

  // opts: { host, room, token, onOpen(send), accept(m), onUp(m), onDown(), onMessage(m), onSync(), onProblem(kind) }
  return function open(opts){
    let peer = null, conn = null, live = false, stopped = false, retry = 0, dialT = 0, again = 0, missed = 0, hiddenAt = 0;
    let direct = true, noRtc = false;                         // guest: route being tried
    let relay = opts.host ? openRelay(true, opts.room, c => listen(c)) : null;
    const later = ms => { if (stopped) return; clearTimeout(retry); retry = setTimeout(attempt, ms); };

    function dropPeer(){ const p = peer; peer = null; if (p) try { p.destroy(); } catch(e){} }
    function dropConn(){
      clearTimeout(dialT); clearInterval(again);
      const c = conn, was = live; conn = null; live = false;
      if (c) try { c.close(); } catch(e){}
      if (was) opts.onDown();
    }
    const usable = () => peer && peer.open && !peer.disconnected && !peer.destroyed;

    function attempt(){
      if (stopped || live) return;
      if (opts.host){ if (!noRtc && !usable()){ dropPeer(); callPeer(); } return; }
      dropConn();
      if (noRtc) direct = false;
      dialT = setTimeout(failed, direct ? DIRECT_MS : RELAY_MS);
      if (direct){ if (usable()) dial(); else { dropPeer(); callPeer(); } return; }
      relay = relay || openRelay(false, opts.room);
      const c = conn = relay.dial(); listen(c);
      again = setInterval(() => { if (c === conn && !live && relay.up()) c.fire('open'); }, 3000); // the first call may have been missed
    }
    function failed(){ // guest: this route does not work, try the other one
      if (stopped || live || opts.host) return;
      if (!direct) opts.onProblem(relay.up() ? 'absent' : 'network');
      dropConn(); direct = !direct; later(200);
    }

    async function callPeer(){
      try { await loadLib(); } catch(e){ return opts.host ? later(5000) : failed(); }
      if (stopped || live || peer || (!opts.host && !direct)) return;
      // reusing the same token lets the host take its own address back at once after a reload
      const p = peer = opts.host ? new Peer(PREFIX + opts.room, { token: opts.token, debug: 0 }) : new Peer({ debug: 0 });
      p.on('open', () => { if (p === peer && !opts.host && direct && !live && !conn) dial(); });
      p.on('connection', c => { if (p !== peer || !opts.host) return c.close(); listen(c); });
      p.on('disconnected', () => { // lost the introduction server; an established link keeps working without it
        if (p !== peer || stopped) return;
        if (opts.host && !live) later(3000);
        else if (live) setTimeout(() => { if (p === peer && live && p.disconnected && !p.destroyed) try { p.reconnect(); } catch(e){} }, 3000);
      });
      p.on('error', e => {
        if (p !== peer || stopped) return;
        if (e.type === 'browser-incompatible') noRtc = true;
        if (live) return;
        if (!opts.host) return direct ? failed() : undefined;
        if (e.type === 'webrtc' || e.type === 'peer-unavailable') return;
        if (!noRtc) later(4000);
      });
    }

    function dial(){
      const c = conn = peer.connect(PREFIX + opts.room, { serialization: 'json', reliable: true });
      if (!c){ conn = null; return failed(); }
      listen(c);
    }

    function listen(c){
      c.on('open', () => { if (c === conn && !opts.host && !live) opts.onOpen(m => c.send(m)); });
      c.on('data', m => {
        if (stopped || !m || typeof m !== 'object') return;
        if (c !== conn){                                   // host side: a newcomer introduces itself
          if (!opts.host || m.k !== 'hello') return;
          if (live && !opts.accept(m)){ c.send({ k: 'full' }); setTimeout(() => c.close(), 1000); return; }
          const old = conn; conn = c; missed = 0;
          if (old) try { old.close(); } catch(e){}
          live = true; opts.onUp(m); return;
        }
        missed = 0;
        if (m.k === 'ping') return c.send({ k: 'pong' });
        if (m.k === 'pong') return;
        if (m.k === 'hello') return opts.host ? opts.onUp(m) : undefined; // our answer got lost: answer again
        if (!live){
          if (m.k === 'full'){ dropConn(); opts.onProblem('full'); return later(10000); }
          if (m.k !== 'state') return;
          clearTimeout(dialT); clearInterval(again); live = true; opts.onUp(m); return;
        }
        opts.onMessage(m);
      });
      const gone = () => { if (c !== conn) return; const was = live; if (!was && !opts.host) return failed(); dropConn(); later(opts.host ? 200 : 1200); };
      c.on('close', gone); c.on('error', gone);
    }

    // heartbeat: a phone that goes to sleep never says goodbye, so silence is what reveals it
    const beat = setInterval(() => {
      if (!live){ if (opts.host) opts.onProblem(relay.up() || usable() ? '' : 'network'); return; }
      if (missed >= MAX_MISSED){ dropConn(); return later(200); }
      missed++; send({ k: 'ping' });
      if (conn && conn.relay) opts.onSync();               // the relay may lose a message: repeating the state repairs it
    }, TICK);
    function wake(){
      if (stopped) return;
      if (document.hidden){ hiddenAt = Date.now(); return; }
      if (Date.now() - hiddenAt < 5000) return;
      if (relay) relay.refresh();
      if (!live){ dropConn(); dropPeer(); return later(0); }
      missed = 1; send({ k: 'ping' });
      setTimeout(() => { if (live && missed > 0){ dropConn(); dropPeer(); later(0); } }, conn.relay ? 7000 : 2500);
    }
    function net(){ if (stopped) return; if (relay) relay.refresh(); if (!live){ dropConn(); dropPeer(); later(300); } }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', net);

    function send(m){ if (conn && conn.open) try { conn.send(m); return true; } catch(e){} return false; }
    function stop(){
      if (stopped) return; stopped = true; live = false;
      clearTimeout(retry); clearTimeout(dialT); clearInterval(again); clearInterval(beat);
      document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', net);
      const p = peer, r = relay; peer = conn = relay = null;
      setTimeout(() => { if (p) try { p.destroy(); } catch(e){} if (r) r.stop(); }, 400); // let a last message leave
    }
    attempt();
    return { send, stop, isLive: () => live, route: () => !live ? '' : conn.relay ? 'relay' : 'direct' };
  };
})();
