// Two-player link for the globe game: a direct browser-to-browser connection (WebRTC, through PeerJS).
// PeerJS's free server only introduces the two browsers to each other; the moves travel directly between them.
// The host owns a fixed address (derived from the room code) so that the guest can always find it again,
// even after a reload, a locked phone or a network change. This file knows nothing about the game itself.
window.DuoLink = (() => {
  const PREFIX = 'cm-globe-', TICK = 4000, MAX_MISSED = 3, DIAL_MS = 15000;
  let lib = null;
  function loadLib(){ // only fetched when someone actually plays with a friend
    return lib || (lib = new Promise((ok, ko) => {
      const s = document.createElement('script');
      s.src = 'peerjs.min.js'; s.onload = ok;
      s.onerror = () => { lib = null; s.remove(); ko(new Error('lib')); };
      document.head.appendChild(s);
    }));
  }

  // opts: { host, room, token, onUp(), onDown(), onMessage(m), onProblem(kind) }
  return function open(opts){
    let peer = null, conn = null, live = false, stopped = false, retry = 0, dialT = 0, missed = 0, hiddenAt = 0;
    const later = ms => { if (stopped) return; clearTimeout(retry); retry = setTimeout(attempt, ms); };

    function dropPeer(){ const p = peer; peer = null; if (p) try { p.destroy(); } catch(e){} }
    function dropConn(){
      clearTimeout(dialT);
      const c = conn, was = live; conn = null; live = false;
      if (c) try { c.close(); } catch(e){}
      if (was) opts.onDown();
    }
    const usable = () => peer && peer.open && !peer.disconnected && !peer.destroyed;

    async function attempt(){
      if (stopped || live) return;
      try { await loadLib(); } catch(e){ opts.onProblem('network'); return later(5000); }
      if (stopped || live) return;
      if (usable()){ if (!opts.host && !conn) dial(); return; }
      dropConn(); dropPeer();
      // reusing the same token lets the host take its own address back at once after a reload
      const p = peer = opts.host ? new Peer(PREFIX + opts.room, { token: opts.token, debug: 0 }) : new Peer({ debug: 0 });
      p.on('open', () => { if (p === peer && !opts.host && !live && !conn) dial(); });
      p.on('connection', c => { if (p !== peer || !opts.host) return c.close(); listen(c); });
      p.on('disconnected', () => { // lost the introduction server; an established link keeps working without it
        if (p !== peer || stopped) return;
        if (live) setTimeout(() => { if (p === peer && live && p.disconnected && !p.destroyed) try { p.reconnect(); } catch(e){} }, 3000);
        else later(3000);
      });
      p.on('error', e => {
        if (p !== peer || stopped) return;
        if (e.type === 'browser-incompatible'){ stop(); return opts.onProblem('unsupported'); }
        if (e.type === 'peer-unavailable'){ if (!live){ dropConn(); opts.onProblem('absent'); later(3000); } return; }
        if (live) return;
        if (e.type !== 'webrtc') opts.onProblem('network');
        later(4000);
      });
    }

    function dial(){
      const c = conn = peer.connect(PREFIX + opts.room, { serialization: 'json', reliable: true });
      if (!c){ conn = null; return later(3000); }
      dialT = setTimeout(() => { if (c === conn && !live){ dropConn(); opts.onProblem('blocked'); later(1500); } }, DIAL_MS);
      listen(c);
    }

    function listen(c){
      c.on('open', () => { if (c === conn && !opts.host) opts.onOpen(m => c.send(m)); });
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
        if (!live){
          if (m.k === 'full'){ dropConn(); opts.onProblem('full'); return later(10000); }
          if (m.k !== 'state') return;
          clearTimeout(dialT); live = true; opts.onUp(m); return;
        }
        opts.onMessage(m);
      });
      const gone = () => { if (c === conn){ dropConn(); later(opts.host ? 200 : 1200); } };
      c.on('close', gone); c.on('error', gone);
    }

    // heartbeat: a phone that goes to sleep never says goodbye, so silence is what reveals it
    const beat = setInterval(() => {
      if (!live) return;
      if (missed >= MAX_MISSED){ dropConn(); return later(200); }
      missed++; send({ k: 'ping' });
    }, TICK);
    function wake(){
      if (stopped) return;
      if (document.hidden){ hiddenAt = Date.now(); return; }
      if (Date.now() - hiddenAt < 5000) return;
      if (!live){ if (opts.host || !conn){ dropConn(); dropPeer(); later(0); } return; }
      missed = 1; send({ k: 'ping' });
      setTimeout(() => { if (live && missed > 0){ dropConn(); dropPeer(); later(0); } }, 2500);
    }
    function net(){ if (!stopped && !live){ dropConn(); dropPeer(); later(300); } }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', net);

    function send(m){ if (conn && conn.open) try { conn.send(m); return true; } catch(e){} return false; }
    function stop(){
      if (stopped) return; stopped = true; live = false;
      clearTimeout(retry); clearTimeout(dialT); clearInterval(beat);
      document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', net);
      const p = peer; peer = conn = null;
      setTimeout(() => { if (p) try { p.destroy(); } catch(e){} }, 400); // let a last message leave
    }
    attempt();
    return { send, stop, isLive: () => live };
  };
})();
