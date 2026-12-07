/* Animated header: a gold price curve drawn live on a slate background.
   The static image (images/background4.jpg, set in css/styles.css) stays as fallback. */
(function () {
    var lead = document.getElementById('lead');
    if (!lead || !window.requestAnimationFrame) return;
    var cv = document.createElement('canvas');
    cv.id = 'lead-canvas';
    cv.setAttribute('aria-hidden', 'true');
    lead.insertBefore(cv, lead.firstChild);
    var ctx = cv.getContext('2d');
    if (!ctx) return;

    // Fine grain (a few levels of brightness at most) that breaks the banding of the dark
    // gradients, which otherwise show as concentric, slightly tinted rings.
    var grain = (function () {
        var g = document.createElement('canvas'); g.width = g.height = 128;
        var gc = g.getContext('2d'); if (!gc) return null;
        var im = gc.createImageData(128, 128), d = im.data;
        for (var p = 0; p < d.length; p += 4) { d[p] = d[p + 1] = d[p + 2] = 255; d[p + 3] = Math.floor(Math.random() * 6); }
        gc.putImageData(im, 0, 0);
        return ctx.createPattern(g, 'repeat');
    })();

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var W, H, N, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var INTRO = 2600, TICK = 900;

    var SEED = 337, seed = SEED;                                   // chosen for a pleasant path; the curve is pure GARCH
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    function gauss() { var u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

    // Returns follow a GARCH(1,1): sigma2 = omega + alpha * eps^2 + beta * sigma2,
    // so calm and agitated periods cluster as on real markets (long-run daily vol 1.3 %).
    var MU = 0.0006, VOL = 0.013, ALPHA = 0.10, BETA = 0.86, OMEGA = VOL * VOL * (1 - ALPHA - BETA);
    var P = [], V = [], last = 100, s2, eps, lo, hi;
    function step() {
        s2 = OMEGA + ALPHA * eps * eps + BETA * s2;
        var sig = Math.sqrt(s2); eps = sig * gauss();
        var r = MU + eps; last *= Math.exp(r); P.push(last);
        V.push((0.5 * sig + Math.abs(r)) * (0.6 + 0.8 * rnd()));   // volume rises with volatility
    }
    function build() {
        P = []; V = []; last = 100; seed = SEED; s2 = VOL * VOL; eps = 0;
        for (var i = 0; i < N + 1; i++) step();
        lo = Math.min.apply(null, P); hi = Math.max.apply(null, P);
    }
    function size() {
        W = lead.clientWidth; H = lead.clientHeight;
        cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var n = Math.max(60, Math.min(200, Math.round(W / 9)));
        if (n !== N) { N = n; build(); }
    }
    size();
    var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(size, 150); });

    // lastTick starts at the end of the intro, so the first slide begins at off = 0
    // instead of shifting the whole curve by one step in a single frame.
    var t0 = performance.now(), lastTick = t0 + INTRO, visible = true, running = false, vmS = 0, flashT = -1e9, ticks = 0, lastFrame = 0, tagY = null;
    if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (e) { visible = e[0].isIntersecting; if (visible) start(); }).observe(lead);
    }
    function start() { if (!running) { running = true; requestAnimationFrame(draw); } }

    var heads = lead.querySelectorAll('#lead-content h1, #lead-content h2');
    var downBtn = lead.querySelector('#lead-down span');
    function overlapsText(x1, y1, x2, y2) {
        var L = lead.getBoundingClientRect();
        for (var k = 0; k < heads.length; k++) {
            var r = heads[k].getBoundingClientRect(), m = 12;
            if (x1 < r.right - L.left + m && x2 > r.left - L.left - m && y1 < r.bottom - L.top + m && y2 > r.top - L.top - m) return true;
        }
        return false;
    }

    // Minimal math typesetting on the canvas: x_t or x_{t-1} for subscripts, x^2 for superscripts
    // (stacked when both follow). Returns the x where the text ends.
    var F_BASE = '400 11px "IBM Plex Mono", monospace', F_SMALL = '400 8px "IBM Plex Mono", monospace';
    function math(str, x, y, draw) {
        var i = 0;
        while (i < str.length) {
            if (str[i] === '_' || str[i] === '^') {
                var sub = null, sup = null;
                while (i < str.length && (str[i] === '_' || str[i] === '^')) {
                    var kind = str[i++], t;
                    if (str[i] === '{') { var j = str.indexOf('}', i); t = str.slice(i + 1, j); i = j + 1; } else t = str[i++];
                    if (kind === '_') sub = t; else sup = t;
                }
                ctx.font = F_SMALL; var w = 0;
                if (sub !== null) { if (draw) ctx.fillText(sub, x, y + 4); w = Math.max(w, ctx.measureText(sub).width); }
                if (sup !== null) { if (draw) ctx.fillText(sup, x, y - 4); w = Math.max(w, ctx.measureText(sup).width); }
                x += w + 1; continue;
            }
            var k = i; while (k < str.length && str[k] !== '_' && str[k] !== '^') k++;
            var run = str.slice(i, k); ctx.font = F_BASE; if (draw) ctx.fillText(run, x, y);
            x += ctx.measureText(run).width; i = k;
        }
        return x;
    }

    function path(xs, ys, cut) { ctx.beginPath(); for (var i = 0; i < cut; i++) i ? ctx.lineTo(xs[i], ys[i]) : ctx.moveTo(xs[i], ys[i]); }

    function draw(now) {
        if (!visible) { running = false; return; }
        // Once live the curve moves slowly: 30 fps looks the same as 60 and halves the work.
        if (!reduce && now - t0 > INTRO + 300 && now - lastFrame < 1000 / 30 - 4) { requestAnimationFrame(draw); return; }
        lastFrame = now;
        var live = !reduce && now - t0 > INTRO;
        if (live) {
            if (now - lastTick > 3 * TICK) lastTick = now;           // back from a hidden tab: no catch-up burst
            while (now - lastTick >= TICK) { step(); P.shift(); V.shift(); lastTick += TICK; flashT = lastTick; ticks++; }
        }
        var off = live ? (now - lastTick) / TICK : 0;
        var prog = reduce ? 1 : Math.min(1, (now - t0) / INTRO), ease = 1 - Math.pow(1 - prog, 3);
        var tlo = Math.min.apply(null, P), thi = Math.max.apply(null, P);
        lo += (tlo - lo) * 0.05; hi += (thi - hi) * 0.05;

        var g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#10131b'); g.addColorStop(1, '#2e3546');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

        var dx = W / (N - 1), span = (hi - lo) || 1;

        // Grid: fades in from the title area (no hard top edge); vertical lines are anchored
        // to the data, one every k points, and scroll with the curve.
        var gg = ctx.createLinearGradient(0, H * 0.32, 0, H * 0.66);
        gg.addColorStop(0, 'rgba(170,180,200,0)'); gg.addColorStop(1, 'rgba(170,180,200,0.07)');
        ctx.strokeStyle = gg; ctx.lineWidth = 1; ctx.beginPath();
        var k = Math.max(1, Math.round(60 / dx)), gs = H * 0.5 / 7;
        for (var c = (k - ticks % k) % k; c <= N; c += k) { var x = c * dx - off * dx; ctx.moveTo(x, H * 0.32); ctx.lineTo(x, H); }
        for (var y = H; y > H * 0.32; y -= gs) { var yy = Math.round(y) - 0.5; ctx.moveTo(0, yy); ctx.lineTo(W, yy); }
        ctx.stroke();
        function yOf(v) { return H * (0.955 - 0.27 * (v - lo) / span); }
        var xs = [], ys = [];
        // N + 1 points: the extra one sits just past the right edge and slides in.
        for (var i = 0; i <= N; i++) { xs.push(i * dx - off * dx); ys.push(yOf(P[i])); }
        // The tip lies between points a and a + 1, at fraction fr. During the intro it moves
        // continuously (no point-by-point jumps); once live it stays glued to the right edge.
        var a, fr;
        if (prog >= 1) { a = N - 1; fr = off; }
        else { var f = (N - 1) * ease; a = Math.floor(f); fr = f - a; }
        var cut = a + 1;
        var tx = xs[a] + (xs[a + 1] - xs[a]) * fr, ty = ys[a] + (ys[a + 1] - ys[a]) * fr;

        var ag = ctx.createLinearGradient(0, H * 0.65, 0, H);
        ag.addColorStop(0, 'rgba(78,88,112,0.95)'); ag.addColorStop(1, 'rgba(40,46,60,0.9)');
        ctx.fillStyle = ag; ctx.beginPath(); ctx.moveTo(xs[0], H);
        for (i = 0; i < cut; i++) ctx.lineTo(xs[i], ys[i]);
        ctx.lineTo(tx, ty); ctx.lineTo(tx, H); ctx.closePath(); ctx.fill();

        if (grain) {                                                   // one grain pixel per screen pixel
            ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = grain; ctx.fillRect(0, 0, cv.width, cv.height); ctx.restore();
        }

        var vm = Math.max.apply(null, V);
        vmS = vmS ? vmS + (vm - vmS) * 0.05 : vm;                    // smoothed, like lo/hi, so bars don't rescale abruptly
        var bcx = -1e9, brad = 0;                                      // bars fade out around the scroll-down button
        if (downBtn) { var L0 = lead.getBoundingClientRect(), br = downBtn.getBoundingClientRect(); bcx = (br.left + br.right) / 2 - L0.left; brad = br.width / 2; }
        for (i = 0; i <= cut && i <= N; i++) {
            var fade = Math.max(0, Math.min(1, (Math.abs(xs[i] - bcx) - brad - 4) / 40));
            var h = Math.min(V[i] / vmS, 1.2) * H * 0.1 * ease * (i === cut ? fr : 1);  // next bar grows in
            ctx.globalAlpha = 0.08 + 0.92 * fade;
            ctx.fillStyle = (P[i] >= (i ? P[i - 1] : P[i])) ? 'rgba(150,162,185,0.5)' : 'rgba(95,106,128,0.5)';
            ctx.fillRect(xs[i] - dx * 0.3, H - h, dx * 0.6, h);
        }
        ctx.globalAlpha = 1;

        function ma(i) { var s = 0; for (var q = i - 29; q <= i; q++) s += P[q]; return yOf(s / 30); }
        if (a >= 29) {
            ctx.setLineDash([5, 5]); ctx.strokeStyle = 'rgba(175,186,206,0.5)'; ctx.lineWidth = 1.2; ctx.beginPath();
            for (i = 29; i < cut; i++) i === 29 ? ctx.moveTo(xs[i], ma(i)) : ctx.lineTo(xs[i], ma(i));
            var m0 = ma(a); ctx.lineTo(tx, m0 + (ma(a + 1) - m0) * fr);
            ctx.stroke(); ctx.setLineDash([]);
        }

        ctx.lineJoin = 'round';
        function curve() { path(xs, ys, cut); ctx.lineTo(tx, ty); }
        ctx.strokeStyle = 'rgba(240,184,90,0.25)'; ctx.lineWidth = 7; curve(); ctx.stroke();
        ctx.strokeStyle = '#F0B85A'; ctx.lineWidth = 2; curve(); ctx.stroke();

        var lx = tx, ly = ty;

        // Model block, top-left of the chart area: the equations that generate the curve,
        // with the current conditional volatility updated live.
        var mL = [
            'SIMULATED PRICE \u00b7 GARCH(1,1)',
            'r_t = ln(P_t / P_{t\u22121}) = \u03bc + \u03b5_t',
            '\u03b5_t = \u03c3_t z_t,   z_t ~ N(0,1)',
            '\u03c3_t^2 = \u03c9 + \u03b1 \u03b5_{t\u22121}^2 + \u03b2 \u03c3_{t\u22121}^2',
            '\u03b1 = ' + ALPHA.toFixed(2) + '   \u03b2 = ' + BETA.toFixed(2),
            '\u03bc = ' + (MU * 100).toFixed(2) + ' %   \u03c3_\u221e = ' + (VOL * 100).toFixed(2) + ' %',
            '\u03c3_t = ' + (Math.sqrt(s2) * 100).toFixed(2) + ' %'
        ];
        ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        var mY = H * 0.5 + 18, mH = 16, mW = 0;
        for (i = 0; i < mL.length; i++) mW = Math.max(mW, math(mL[i], 0, 0, false));
        if (!overlapsText(16, mY - 10, 16 + mW, mY + mH * (mL.length - 1) + 10)) {  // hidden where it would touch the title (e.g. on phones)
            for (i = 0; i < mL.length; i++) {
                var isSig = i === mL.length - 1;                        // live conditional volatility, in gold
                ctx.fillStyle = isSig ? 'rgba(240,184,90,' + (0.7 * ease) + ')' : 'rgba(190,200,220,' + (0.42 * ease) + ')';
                math(mL[i], 16, mY + i * mH, true);
            }
        }

        // Price tag above the live dot: last price and tick-to-tick change, flashing on each tick.
        var tagA = reduce ? 1 : Math.max(0, Math.min(1, (now - t0 - INTRO) / 500));
        if (tagA > 0) {
            var pr = P[N - 1], ch = pr / P[N - 2] - 1, up = ch >= 0;
            var col = up ? '127,199,154' : '224,122,106';
            var fl = Math.max(0, 1 - (now - flashT) / 700);
            var t1 = pr.toFixed(2), t2 = (up ? '\u25b2 ' : '\u25bc ') + Math.abs(ch * 100).toFixed(2) + ' %';
            ctx.font = '400 13px "IBM Plex Mono", monospace'; var w1 = ctx.measureText(t1).width;
            ctx.font = '400 11px "IBM Plex Mono", monospace'; var w2 = ctx.measureText(t2).width;
            var bw = w1 + w2 + 30, bh = 24, bx = W - 14 - bw, top = ly;
            for (i = 0; i <= cut && i <= N; i++) if (xs[i] > bx - 8) top = Math.min(top, ys[i]);   // clear of the recent highs
            var target = Math.max(H * 0.5 + 34, top - 14 - bh);
            tagY = tagY === null ? target : tagY + (target - tagY) * 0.12;
            var by = tagY;
            ctx.globalAlpha = tagA;
            ctx.fillStyle = 'rgba(16,19,27,0.78)'; ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 4); else ctx.rect(bx, by, bw, bh);
            ctx.fill();
            if (fl > 0) { ctx.fillStyle = 'rgba(' + col + ',' + (0.22 * fl) + ')'; ctx.fill(); }
            ctx.strokeStyle = 'rgba(' + col + ',' + (0.35 + 0.45 * fl) + ')'; ctx.lineWidth = 1; ctx.stroke();
            ctx.font = '400 13px "IBM Plex Mono", monospace'; ctx.fillStyle = '#fae8c4';
            ctx.fillText(t1, bx + 10, by + bh / 2 + 0.5);
            ctx.font = '400 11px "IBM Plex Mono", monospace'; ctx.fillStyle = 'rgb(' + col + ')';
            ctx.fillText(t2, bx + 20 + w1, by + bh / 2 + 0.5);
            ctx.globalAlpha = 1;
        }
        var pulse = reduce ? 0.5 : (Math.sin(now / 400) + 1) / 2;
        ctx.fillStyle = 'rgba(240,184,90,' + (0.15 + 0.2 * pulse) + ')'; ctx.beginPath(); ctx.arc(lx, ly, 6 + 5 * pulse, 0, 7); ctx.fill();
        ctx.fillStyle = '#fae8c4'; ctx.beginPath(); ctx.arc(lx, ly, 3, 0, 7); ctx.fill();

        if (reduce) { running = false; return; }
        requestAnimationFrame(draw);
    }
    start();
})();
