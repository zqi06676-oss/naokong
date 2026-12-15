/* =========================================================
   粒子特效 · Canvas 2D
   环境余烬 / 冰晶、命中火花、能量汇聚、刀光、冲击波
   ========================================================= */
window.FX = (function () {
  'use strict';

  var cvs = null;
  var ctx = null;
  var W = 0, H = 0, DPR = 1;
  var parts = [];
  var rings = [];
  var slashes = [];
  var beams = [];
  var trails = [];
  var last = 0;
  var emberTimer = 0;
  var frostTimer = 0;
  var dustTimer = 0;
  var ambientOn = true;
  var MAX_PARTS = 420;

  function rand(a, b) { return a + Math.random() * (b - a); }

  function init(canvas) {
    cvs = canvas;
    ctx = cvs.getContext('2d');
    resize();
    window.addEventListener('resize', resize);
    requestAnimationFrame(loop);
  }

  function resize() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth;
    H = window.innerHeight;
    cvs.width = Math.floor(W * DPR);
    cvs.height = Math.floor(H * DPR);
    cvs.style.width = W + 'px';
    cvs.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function add(p) {
    if (parts.length > MAX_PARTS) parts.shift();
    parts.push(p);
  }

  function spawnEmber() {
    add({
      type: 'ember',
      x: rand(W * 0.04, W * 0.34),
      y: rand(H * 0.45, H * 0.92),
      vx: rand(-8, 12),
      vy: rand(-34, -14),
      grav: -4,
      drag: 0.995,
      size: rand(0.8, 2.2),
      life: 0,
      max: rand(3.4, 7.2),
      color: Math.random() > 0.35 ? '255,120,50' : '255,190,110'
    });
  }

  function spawnFrost() {
    add({
      type: 'shard',
      x: rand(W * 0.66, W * 0.96),
      y: rand(H * 0.05, H * 0.5),
      vx: rand(-10, 10),
      vy: rand(10, 30),
      grav: 1.5,
      drag: 0.997,
      size: rand(1.2, 2.8),
      life: 0,
      max: rand(4, 8),
      rot: rand(0, Math.PI * 2),
      vr: rand(-0.6, 0.6),
      color: Math.random() > 0.4 ? '120,215,255' : '190,230,255'
    });
  }

  function spawnDust() {
    add({
      type: 'dust',
      x: rand(W * 0.2, W * 0.8),
      y: rand(H * 0.5, H * 0.85),
      vx: rand(-4, 4),
      vy: rand(-10, -3),
      grav: 0,
      drag: 0.999,
      size: rand(0.6, 1.4),
      life: 0,
      max: rand(4, 8),
      color: '232,195,122'
    });
  }

  function burst(x, y, color, count, kind) {
    for (var i = 0; i < count; i++) {
      var a = Math.random() * Math.PI * 2;
      var sp = rand(60, kind === 'big' ? 460 : 260);
      add({
        type: kind === 'ice' ? 'shard' : 'spark',
        x: x,
        y: y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 40,
        grav: kind === 'ice' ? 160 : 220,
        drag: 0.985,
        size: rand(1.4, 3.4),
        life: 0,
        max: rand(0.55, 1.15),
        rot: a,
        vr: rand(-4, 4),
        color: color
      });
    }
  }

  function ring(x, y, color, from, to, dur, width) {
    rings.push({
      x: x, y: y,
      r0: from || 10,
      r1: to || 120,
      life: 0,
      max: dur || 0.55,
      color: color,
      width: width || 3
    });
  }

  function slash(x, y, dir, color) {
    for (var i = 0; i < 2; i++) {
      slashes.push({
        x: x,
        y: y,
        dir: dir,
        angle: (dir > 0 ? -0.55 : 0.55) + (i ? 0.5 : -0.2),
        life: 0,
        max: 0.34 + i * 0.07,
        color: color,
        offset: i ? 12 : 0
      });
    }
  }

  function beam(x1, y1, x2, y2, color) {
    beams.push({
      x1: x1, y1: y1, x2: x2, y2: y2,
      color: color || '232,195,122',
      life: 0,
      max: 0.3
    });
  }

  // 近战冲刺残影：从角色到目标的渐隐光带
  function trail(x1, y1, x2, y2, color, width) {
    trails.push({
      x1: x1, y1: y1, x2: x2, y2: y2,
      color: color || '232,195,122',
      width: width || 12,
      life: 0,
      max: 0.42
    });
  }

  function impact(x, y, color, kind) {    burst(x, y, color, kind === 'big' ? 52 : 34, kind);
    ring(x, y, color, 8, kind === 'big' ? 190 : 130, 0.55, kind === 'big' ? 4 : 2.5);
    if (kind === 'ice') {
      burst(x, y, '210,240,255', 16, 'ice');
    }
  }

  function charge(x, y, color) {
    for (var i = 0; i < 26; i++) {
      var a = rand(0, Math.PI * 2);
      var r = rand(40, 110);
      add({
        type: 'orb',
        x: x + Math.cos(a) * r,
        y: y + rand(20, 90),
        vx: -Math.cos(a) * rand(30, 70),
        vy: rand(-160, -70),
        grav: -30,
        drag: 0.99,
        size: rand(1.4, 3.2),
        life: 0,
        max: rand(0.5, 1.1),
        color: color
      });
    }
    ring(x, y + 40, color, 20, 120, 0.7, 2);
  }

  function victory(color) {
    var cx = W / 2;
    var cy = H * 0.45;
    for (var i = 0; i < 90; i++) {
      var a = rand(0, Math.PI * 2);
      var sp = rand(90, 520);
      add({
        type: 'spark',
        x: cx,
        y: cy,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 90,
        grav: 240,
        drag: 0.988,
        size: rand(1.4, 3.6),
        life: 0,
        max: rand(0.8, 1.8),
        color: Math.random() > 0.4 ? '255,215,140' : color
      });
    }
    ring(cx, cy, '255,220,150', 20, 420, 1.1, 4);
  }

  function step(dt) {
    var dts = dt / 1000;

    emberTimer += dt;
    frostTimer += dt;
    dustTimer += dt;
    if (ambientOn) {
      if (emberTimer > 92) { emberTimer = 0; if (parts.length < MAX_PARTS * 0.8) spawnEmber(); }
      if (frostTimer > 118) { frostTimer = 0; if (parts.length < MAX_PARTS * 0.8) spawnFrost(); }
      if (dustTimer > 340) { dustTimer = 0; if (parts.length < MAX_PARTS * 0.7) spawnDust(); }
    }

    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.life += dts;
      if (p.life >= p.max) { parts.splice(i, 1); continue; }
      p.x += p.vx * dts;
      p.y += p.vy * dts;
      p.vy += p.grav * dts;
      p.vx *= p.drag;
      p.vy *= p.drag;
      if (p.rot !== undefined) p.rot += p.vr * dts;
    }

    for (var r = rings.length - 1; r >= 0; r--) {
      var g = rings[r];
      g.life += dts;
      if (g.life >= g.max) rings.splice(r, 1);
    }

    for (var s = slashes.length - 1; s >= 0; s--) {
      var sl = slashes[s];
      sl.life += dts;
      if (sl.life >= sl.max) slashes.splice(s, 1);
    }

    for (var b = beams.length - 1; b >= 0; b--) {
      var bm = beams[b];
      bm.life += dts;
      if (bm.life >= bm.max) beams.splice(b, 1);
    }

    for (var tr = trails.length - 1; tr >= 0; tr--) {
      var tl = trails[tr];
      tl.life += dts;
      if (tl.life >= tl.max) trails.splice(tr, 1);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';

    // 近战冲刺残影
    for (var ti = 0; ti < trails.length; ti++) {
      var tl = trails[ti];
      var kt = Math.min(1, tl.life / tl.max);
      var alpha = 0.75 * (1 - kt);
      ctx.save();
      var tg = ctx.createLinearGradient(tl.x1, tl.y1, tl.x2, tl.y2);
      tg.addColorStop(0, 'rgba(' + tl.color + ',0)');
      tg.addColorStop(0.45, 'rgba(' + tl.color + ',' + alpha + ')');
      tg.addColorStop(1, 'rgba(255,250,240,' + (alpha * 0.9) + ')');
      ctx.strokeStyle = tg;
      ctx.lineWidth = tl.width * (1 - kt * 0.55);
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(' + tl.color + ',.9)';
      ctx.shadowBlur = 22;
      ctx.beginPath();
      ctx.moveTo(tl.x1, tl.y1);
      ctx.lineTo(tl.x2, tl.y2);
      ctx.stroke();
      ctx.restore();
    }

    // 攻击弹道
    for (var bi = 0; bi < beams.length; bi++) {
      var bm = beams[bi];
      var k = Math.min(1, bm.life / bm.max);
      var ex = bm.x1 + (bm.x2 - bm.x1) * k;
      var ey = bm.y1 + (bm.y2 - bm.y1) * k;
      ctx.save();
      var grad = ctx.createLinearGradient(bm.x1, bm.y1, ex, ey);
      grad.addColorStop(0, 'rgba(' + bm.color + ',0)');
      grad.addColorStop(0.6, 'rgba(' + bm.color + ',.6)');
      grad.addColorStop(1, 'rgba(' + bm.color + ',.95)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(' + bm.color + ',.9)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.moveTo(bm.x1, bm.y1);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,250,240,.95)';
      ctx.beginPath();
      ctx.arc(ex, ey, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 冲击波
    for (var r = 0; r < rings.length; r++) {
      var g = rings[r];
      var k = g.life / g.max;
      var rad = g.r0 + (g.r1 - g.r0) * (1 - Math.pow(1 - k, 2));
      ctx.beginPath();
      ctx.arc(g.x, g.y, rad, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(' + g.color + ',' + (0.55 * (1 - k)) + ')';
      ctx.lineWidth = g.width * (1 - k * 0.6);
      ctx.stroke();
    }

    // 刀光
    for (var s = 0; s < slashes.length; s++) {
      var sl = slashes[s];
      var k2 = sl.life / sl.max;
      ctx.save();
      ctx.translate(sl.x, sl.y);
      ctx.rotate(sl.angle);
      ctx.beginPath();
      var start = -1.15 + k2 * 0.35;
      var end = start + 1.5 * Math.min(1, k2 * 3.2);
      ctx.arc(0, 0, 92 + sl.offset, start, end);
      ctx.strokeStyle = 'rgba(' + sl.color + ',' + (0.9 * (1 - k2)) + ')';
      ctx.lineWidth = 9 * (1 - k2 * 0.5);
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 92 + sl.offset, start, end);
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.8 * (1 - k2)) + ')';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }

    // 粒子
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var lifeK = p.life / p.max;
      var alpha = Math.min(1, (1 - lifeK) * 1.6);
      if (p.type === 'spark') {
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.018, p.y - p.vy * 0.018);
        ctx.strokeStyle = 'rgba(' + p.color + ',' + alpha + ')';
        ctx.lineWidth = p.size;
        ctx.lineCap = 'round';
        ctx.stroke();
      } else if (p.type === 'shard') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = 'rgba(' + p.color + ',' + (alpha * 0.85) + ')';
        ctx.fillRect(-p.size * 0.5, -p.size * 1.6, p.size, p.size * 3.2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 + (1 - lifeK) * 0.6), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(' + p.color + ',' + (alpha * 0.28) + ')';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,250,235,' + (alpha * 0.85) + ')';
        ctx.fill();
      }
    }

    ctx.globalCompositeOperation = 'source-over';
  }

  function loop(t) {
    requestAnimationFrame(loop);
    if (!last) last = t;
    var dt = Math.min(48, t - last);
    last = t;
    step(dt);
    draw();
  }

  return {
    init: init,
    impact: impact,
    burst: burst,
    ring: ring,
    slash: slash,
    charge: charge,
    beam: beam,
    trail: trail,
    victory: victory,
    reset: function () {
      parts.length = 0;
      rings.length = 0;
      slashes.length = 0;
      beams.length = 0;
      trails.length = 0;
    },
    setAmbient: function (on) { ambientOn = !!on; }
  };
}());
