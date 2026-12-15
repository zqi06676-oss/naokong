/* =========================================================
   脑控峡谷 · 1V1 实时对战
   - 只有祝融、共工两名主角，鼠标点地移动，镜头跟随
   - 鼠标悬停即锁定目标，出手仍靠脑电识别（专注）；单人模式敌方由 AI 操作
   - 专注 → 3 秒强化普攻；放松 → 攒能量
   - 初始 3 点能量，脑电攻击消耗 1 点，蓄能 +1 点
   - 生命只在回到己方泉水（基地）范围内恢复
   - 阵亡可复活；推掉敌方防御塔后才能打水晶塔，摧毁水晶塔获胜
   - 脑电协议与 game/algo/bridge.py 一致，每 3 秒一个识别窗口
   ========================================================= */
(function () {
  'use strict';

  /* ---------------- 工具 ---------------- */
  var TAU = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function $(s, r) { return (r || document).querySelector(s); }

  /* ---------------- 地图 ---------------- */
  var BUILD = '2026-12-15l';
  var WORLD = { w: 2560, h: 1440 };
  var VIEW_W = 1060;

  var BASE = [{ x: 640, y: 1148 }, { x: 1962, y: 288 }];
  var TOWER_POS = [{ x: 1238, y: 792, team: 0 }, { x: 1616, y: 456, team: 1 }];
  var NEXUS_POS = [{ x: 640, y: 1148, team: 0 }, { x: 1962, y: 288, team: 1 }];

  var HEROES = [
    { name: '祝融', title: '赤炎之主', team: 0, color: '#ff7a3c', glow: '255,140,70', skin: 'assets/hero_fire.webp', face: 'assets/moba/hero_fire_splash.jpg' },
    { name: '共工', title: '玄渊之主', team: 1, color: '#4ed4ff', glow: '110,210,255', skin: 'assets/hero_water.webp', face: 'assets/moba/hero_water_splash.jpg' }
  ];

  var BUSHES = [
    { x: 880, y: 880, r: 78 }, { x: 1130, y: 1010, r: 66 },
    { x: 1330, y: 470, r: 74 }, { x: 1600, y: 700, r: 80 },
    { x: 1690, y: 300, r: 62 }, { x: 930, y: 1130, r: 70 },
    { x: 1480, y: 830, r: 72 }, { x: 1220, y: 620, r: 68 }
  ];

  var RULE = {
    HP: 950, AD: 66, RANGE: 215, ASPD: 0.85, SPEED: 320, ARMOR: 26,
    TOWER_HP: 760, TOWER_AD: 46, TOWER_RANGE: 300, TOWER_INTERVAL: 1.15, TOWER_ARMOR: 40,
    NEXUS_HP: 1200, NEXUS_AD: 58, NEXUS_RANGE: 330, NEXUS_INTERVAL: 1.25, NEXUS_ARMOR: 45,
    ENERGY_START: 3, ENERGY_MAX: 5, WINDOW_MS: 3000, RESPAWN: 7
  };

  /* ---------------- 状态 ---------------- */
  var G = {
    phase: 'idle',
    mode: 'ws',
    t: 0,
    uid: 0,
    units: [],
    heroes: [],
    player: null,
    enemy: null,
    energy: [RULE.ENERGY_START, RULE.ENERGY_START],
    kills: [0, 0],
    proj: [],
    parts: [],
    floats: [],
    cam: { x: BASE[0].x, y: BASE[0].y },
    scale: 1.4,
    viewW: VIEW_W,
    viewH: 700,
    mouse: { sx: 0, sy: 0, inside: false },
    lock: null,
    lockWarnAt: -9,
    noLockHintAt: -9,
    over: false,
    winner: null,
    shake: 0,
    calloutUntil: 0,
    lastAttackAt: 0,
    eeg: {
      ws: null, url: 'ws://127.0.0.1:8765', status: 'off', connected: false,
      round: 0, attempt: 0, lastAction: null, lastConf: null, noneAt: -9,
      windowStart: 0, waiting: false, pulse: [0, 0], charge: [0, 0], timer: 0
    },
    stats: { attacks: 0, charges: 0, none: 0, dmg: 0 },
    diag: null,
    checkReady: false,
    checkSource: '',
    net: { player: 0, room: '', matched: false, peer: '', state: 'none', detail: '', peerLockId: 0, guestLockSent: -1, warnAt: -9, driftWarnAt: -9, ackCount: 0, hostAck: 0 },
    mirror: false,
    netSentAt: 0
  };

  var el = {};
  var canvas, ctx, dpr = 1, cssW = 0, cssH = 0;
  var bgImg = new Image(), bgReady = false;
  var skinImg = [new Image(), new Image()], skinReady = [false, false];
  var lastHud = 0, lastFrame = 0, toastTimer = 0, rafId = 0, matchToken = 0, checkTimer = 0;

  /* ---------------- DOM ---------------- */
  function cacheDom() {
    el.game = $('#game');
    el.hp = [$('#hp0'), $('#hp1')];
    el.hpT = [$('#hpT0'), $('#hpT1')];
    el.kill = [$('#kill0'), $('#kill1')];
    el.clock = $('#clock');
    el.eegDot = $('#eegDot');
    el.eegConn = $('#eegConn');
    el.eegState = $('#eegState');
    el.eegBar = $('#eegBar');
    el.callout = $('#callout');
    el.calloutMain = $('#calloutMain');
    el.calloutSub = $('#calloutSub');
    el.deathVeil = $('#deathVeil');
    el.deathTimer = $('#deathTimer');
    el.dockImg = $('#dockImg');
    el.dockName = $('#dockName');
    el.dockTitle = $('#dockTitle');
    el.dockHp = $('#dockHp');
    el.dockHpT = $('#dockHpT');
    el.dockPips = $('#dockPips');
    el.skAttack = $('#skAttack');
    el.skCharge = $('#skCharge');
    el.startScreen = $('#startScreen');
    el.modeRow = $('#modeRow');
    el.wsUrl = $('#wsUrl');
    el.btnConnect = $('#btnConnect');
    el.wsState = $('#wsState');
    el.roomRow = $('#roomRow');
    el.netRoom = $('#netRoom');
    el.netState = $('#netState');
    el.btnStart = $('#btnStart');
    el.btnCheck = $('#btnCheck');
    el.checkModal = $('#checkModal');
    el.checkGrid = $('#checkGrid');
    el.checkOverall = $('#checkOverall');
    el.checkHint = $('#checkHint');
    el.btnCheckClose = $('#btnCheckClose');
    el.btnCheckConnect = $('#btnCheckConnect');
    el.btnRecheck = $('#btnRecheck');
    el.btnCheckGo = $('#btnCheckGo');
    el.endScreen = $('#endScreen');
    el.endTitle = $('#endTitle');
    el.endSub = $('#endSub');
    el.endStats = $('#endStats');
    el.btnAgain = $('#btnAgain');
    el.btnHome = $('#btnHome');
    el.toast = $('#toast');
  }

  /* ---------------- 画布 ---------------- */
  function setupCanvas() {
    canvas = $('#world');
    ctx = canvas.getContext('2d');
    resize();
    window.addEventListener('resize', resize);
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = window.innerWidth;
    cssH = window.innerHeight;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    G.scale = cssW / VIEW_W;
    G.viewW = cssW / G.scale;
    G.viewH = cssH / G.scale;
    clampCam();
  }

  function clampCam() {
    var hw = Math.min(G.viewW / 2, WORLD.w / 2);
    var hh = Math.min(G.viewH / 2, WORLD.h / 2);
    G.cam.x = clamp(G.cam.x, hw, WORLD.w - hw);
    G.cam.y = clamp(G.cam.y, hh, WORLD.h - hh);
    if (WORLD.w <= G.viewW) G.cam.x = WORLD.w / 2;
    if (WORLD.h <= G.viewH) G.cam.y = WORLD.h / 2;
  }

  function screenToWorld(sx, sy) {
    return {
      x: G.cam.x + (sx - cssW / 2) / G.scale,
      y: G.cam.y + (sy - cssH / 2) / G.scale
    };
  }

  /* ---------------- 单位 ---------------- */
  function addUnit(o) {
    o.id = ++G.uid;
    o.cd = 0;
    o.atkAnim = 0;
    o.hitFlash = 0;
    o.runPhase = rand(0, TAU);
    o.moving = false;
    o.face = o.team === 0 ? 1 : -1;
    o.alive = true;
    G.units.push(o);
    return o;
  }

  function makeHero(team, def) {
    return addUnit({
      kind: 'hero', team: team, name: def.name, title: def.title,
      color: def.color, glam: def.glow, skin: def.skin, portrait: def.face, face: 1,
      x: BASE[team].x + (team === 0 ? 90 : -90),
      y: BASE[team].y + (team === 0 ? -70 : 70),
      r: 26, tall: 148,
      maxHp: RULE.HP, hp: RULE.HP, ad: RULE.AD, range: RULE.RANGE,
      aspd: RULE.ASPD, speed: RULE.SPEED, armor: RULE.ARMOR,
      moveTarget: null, target: null, think: 0,
      attackUntil: 0, chargeUntil: 0, chargeGlow: 0,
      respawnAt: 0, control: 'eeg', aiAttack: false, retreat: false,
      dmgDealt: 0, lastAttacker: null
    });
  }

  function makeTower(team) {
    var p = TOWER_POS[team];
    return addUnit({
      kind: 'tower', team: team, x: p.x, y: p.y, r: 46, tall: 168,
      maxHp: RULE.TOWER_HP, hp: RULE.TOWER_HP,
      ad: RULE.TOWER_AD, range: RULE.TOWER_RANGE, interval: RULE.TOWER_INTERVAL,
      armor: RULE.TOWER_ARMOR, speed: 0, name: '防御塔'
    });
  }

  function makeNexus(team) {
    var p = NEXUS_POS[team];
    return addUnit({
      kind: 'nexus', team: team, x: p.x, y: p.y, r: 64, tall: 210,
      maxHp: RULE.NEXUS_HP, hp: RULE.NEXUS_HP,
      ad: RULE.NEXUS_AD, range: RULE.NEXUS_RANGE, interval: RULE.NEXUS_INTERVAL,
      armor: RULE.NEXUS_ARMOR, speed: 0, name: '水晶塔'
    });
  }

  function buildWorld() {
    G.units.length = 0;
    G.heroes.length = 0;
    G.proj.length = 0;
    G.parts.length = 0;
    G.floats.length = 0;
    G.t = 0;
    G.kills = [0, 0];
    G.over = false;
    G.winner = null;
    G.lock = null;
    G.lockWarnAt = -9;
    G.noLockHintAt = -9;
    G.shake = 0;
    G.energy = [RULE.ENERGY_START, RULE.ENERGY_START];
    G.stats = { attacks: 0, charges: 0, none: 0, dmg: 0 };
    G.calloutUntil = 0;
    G.eeg.pulse = [0, 0];
    G.eeg.charge = [0, 0];

    G.heroes.push(makeHero(0, HEROES[0]));
    G.heroes.push(makeHero(1, HEROES[1]));
    makeTower(0);
    makeTower(1);
    makeNexus(0);
    makeNexus(1);

    G.player = G.heroes[0];
    G.enemy = G.heroes[1];
    G.cam.x = G.player.x;
    G.cam.y = G.player.y;
    clampCam();
  }

  /* ---------------- 播报 ---------------- */
  function toast(text) {
    el.toast.textContent = text;
    el.toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.toast.classList.remove('show'); }, 1700);
  }

  function callout(main, sub, cls) {
    el.calloutMain.textContent = main;
    el.calloutSub.textContent = sub || '';
    el.callout.className = 'callout show' + (cls ? ' ' + cls : '');
    G.calloutUntil = G.t + 2.2;
  }

  /* ---------------- 特效 ---------------- */
  function burst(x, y, color, n, spd, size) {
    for (var i = 0; i < n; i++) {
      var a = rand(0, TAU), s = rand(spd * 0.3, spd);
      G.parts.push({
        x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: rand(0.25, 0.62), max: 0.62, color: color,
        size: size || rand(2, 4.5), drag: 3.4, kind: 'dot'
      });
    }
  }

  function ring(x, y, color, size, life) {
    G.parts.push({ x: x, y: y, vx: 0, vy: 0, life: life || 0.5, max: life || 0.5, color: color, size: size || 30, kind: 'ring' });
  }

  function slash(x, y, ang, color, scale) {
    G.parts.push({
      x: x, y: y, vx: 0, vy: 0, life: 0.26, max: 0.26,
      color: color, size: 46 * (scale || 1), ang: ang, kind: 'slash'
    });
  }

  function floater(x, y, text, color, big) {
    G.floats.push({
      x: x + rand(-8, 8), y: y, text: text, color: color,
      life: 0.85, max: 0.85, size: big ? 19 : 14, vy: big ? -48 : -36
    });
  }

  function dust(x, y, dir) {
    G.parts.push({
      x: x + rand(-10, 10), y: y + rand(-3, 4),
      vx: -dir * rand(8, 26), vy: rand(-18, -4),
      life: 0.45, max: 0.45, color: 'rgba(200,184,150,.5)',
      size: rand(2.5, 5), drag: 2.2, kind: 'dot'
    });
  }

  /* ---------------- 目标与伤害 ---------------- */
  function isVulnerable(u) {
    if (!u.alive) return false;
    if (u.kind === 'nexus') {
      var tower = null;
      for (var i = 0; i < G.units.length; i++) {
        if (G.units[i].kind === 'tower' && G.units[i].team === u.team) tower = G.units[i];
      }
      return !tower || !tower.alive;
    }
    return true;
  }

  function dealDamage(target, amount, src, crit) {
    if (!target || !target.alive) return 0;
    var armor = target.armor || 0;
    var dmg = Math.max(4, amount * (100 / (100 + armor)));
    target.hp -= dmg;
    target.hitFlash = 0.18;
    if (src && src.kind === 'hero') {
      src.dmgDealt += dmg;
      if (src === G.player) G.stats.dmg += dmg;
    }
    if (target.kind === 'hero') {
      target.lastAttacker = src;
      G.shake = Math.min(9, G.shake + (crit ? 6 : 3));
    }
    floater(target.x, target.y - (target.tall || 60) * 0.62, Math.round(dmg), crit ? '#ffe08a' : '#fff3dc', crit);
    if (target.hp <= 0) killUnit(target, src);
    return dmg;
  }

  function tryAttack(u, target) {
    if (!target || !target.alive || u.cd > 0) return false;
    if (!isVulnerable(target)) return false;
    if (dist(u, target) > u.range + target.r) return false;
    u.cd = 1 / u.aspd;
    u.atkAnim = 0.3;
    u.face = target.x >= u.x ? 1 : -1;
    var ang = Math.atan2(target.y - u.y, target.x - u.x);
    var dmg = u.ad;
    if (u.chargeGlow > 0.5) { dmg *= 1.7; u.chargeGlow = 0; }
    slash(u.x, u.y - 54, ang, u.team === 0 ? 'rgba(255,150,60,.95)' : 'rgba(120,220,255,.95)', u.kind === 'hero' ? 1 : 0.7);
    G.proj.push({
      x: u.x + Math.cos(ang) * 26, y: u.y - 46 + Math.sin(ang) * 20,
      target: target, speed: u.kind === 'hero' ? 1050 : 1650,
      dmg: dmg, src: u, ang: ang, crit: dmg > u.ad,
      color: u.team === 0 ? '#ffb15c' : '#7fe6ff', hero: u.kind === 'hero'
    });
    return true;
  }

  /* ---------------- 死亡与复活 ---------------- */
  function killUnit(u, src) {
    if (!u.alive) return;
    u.alive = false;
    u.hp = 0;
    u.moveTarget = null;
    if (G.lock === u) G.lock = null;

    if (u.kind === 'hero') {
      var killer = src && src.kind === 'hero' ? src : (u.lastAttacker && u.lastAttacker.kind === 'hero' ? u.lastAttacker : null);
      G.kills[1 - u.team]++;
      u.respawnAt = G.t + RULE.RESPAWN;
      burst(u.x, u.y - 60, u.team === 0 ? 'rgba(255,130,60,.95)' : 'rgba(120,220,255,.95)', 46, 360, 5);
      ring(u.x, u.y - 30, 'rgba(255,255,255,.7)', 70, 0.7);
      G.shake = 10;
      if (u === G.player) callout('你 已 阵 亡', '', 'fire');
      else if (killer === G.player) callout('击 杀', '共工 已倒下', 'water');
      return;
    }

    if (u.kind === 'tower') {
      burst(u.x, u.y - 70, 'rgba(255,210,140,.95)', 60, 400, 6);
      ring(u.x, u.y, 'rgba(255,200,120,.8)', 110, 0.9);
      G.shake = 9;
      callout(u.team === 0 ? '我方防御塔被摧毁' : '敌方防御塔被摧毁', '水晶塔已暴露', u.team === 0 ? 'water' : 'fire');
      return;
    }

    if (u.kind === 'nexus') {
      G.over = true;
      G.winner = 1 - u.team;
      burst(u.x, u.y - 80, '#ffe9b0', 90, 460, 7);
      ring(u.x, u.y - 40, 'rgba(255,240,200,.95)', 170, 1.2);
      G.shake = 16;
      endMatch();
    }
  }

  function respawn(h) {
    h.alive = true;
    h.hp = h.maxHp;
    h.x = BASE[h.team].x + (h.team === 0 ? 90 : -90);
    h.y = BASE[h.team].y + (h.team === 0 ? -70 : 70);
    h.moveTarget = null;
    h.cd = 0;
    h.chargeGlow = 0;
    h.attackUntil = 0;
    h.chargeUntil = 0;
    ring(h.x, h.y, h.team === 0 ? 'rgba(255,170,90,.9)' : 'rgba(120,220,255,.9)', 60, 0.6);
    if (h === G.player) {
      G.cam.x = h.x; G.cam.y = h.y;
      clampCam();
    }
  }

  /* ---------------- 移动 ---------------- */
  function moveTo(u, tx, ty, dt) {
    var dx = tx - u.x, dy = ty - u.y;
    var d = Math.hypot(dx, dy);
    if (d < 0.001) return;
    var step = Math.min(d, u.speed * dt);
    u.x += dx / d * step;
    u.y += dy / d * step;
    if (Math.abs(dx) > 2) u.face = dx > 0 ? 1 : -1;
    u.moving = true;
    u.runPhase += dt * (6 + u.speed * 0.022);
    if (Math.random() < dt * 11) dust(u.x, u.y, u.face);
    u.x = clamp(u.x, 80, WORLD.w - 80);
    u.y = clamp(u.y, 80, WORLD.h - 80);
  }

  function separate() {
    var a = G.heroes[0], b = G.heroes[1];
    if (!a.alive || !b.alive) return;
    var dx = b.x - a.x, dy = b.y - a.y;
    var d = Math.hypot(dx, dy), min = a.r + b.r;
    if (d > 0.001 && d < min) {
      var push = (min - d) * 0.5, nx = dx / d, ny = dy / d;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
    }
  }

  /* ---------------- 英雄 ---------------- */
  function heroTick(h, dt) {
    h.atkAnim = Math.max(0, h.atkAnim - dt * 3.4);
    h.hitFlash = Math.max(0, h.hitFlash - dt);
    h.chargeGlow = Math.max(0, h.chargeGlow - dt * 0.55);

    if (!h.alive) {
      if (G.t >= h.respawnAt) respawn(h);
      return;
    }
    h.cd -= dt;

    // 放松：蓄力（只攒能量与强化下一击，不回血）
    if (h.chargeUntil > G.t) {
      h.chargeGlow = Math.min(1.2, h.chargeGlow + dt * 0.65);
      if (Math.random() < dt * 22) {
        G.parts.push({
          x: h.x + rand(-22, 22), y: h.y + rand(-6, 10),
          vx: rand(-8, 8), vy: -rand(36, 80), life: 0.7, max: 0.7,
          color: h.team === 0 ? 'rgba(255,190,110,.9)' : 'rgba(140,235,255,.9)',
          size: rand(2, 4), drag: 0.5, kind: 'dot'
        });
      }
    } else if (h.chargeGlow > 0) {
      h.chargeGlow = Math.max(0, h.chargeGlow - dt * 0.25);
    }

    // 回城回血：只有站在己方泉水（基地）范围内才恢复生命
    var home = h.team === 0 ? NEXUS_POS[0] : NEXUS_POS[1];
    if (dist(h, home) < 230) {
      h.hp = Math.min(h.maxHp, h.hp + h.maxHp * 0.14 * dt);
      if (Math.random() < dt * 16) {
        G.parts.push({
          x: h.x + rand(-26, 26), y: h.y + rand(-4, 8),
          vx: 0, vy: -rand(34, 74), life: 0.7, max: 0.7,
          color: 'rgba(150,255,190,.9)', size: rand(2, 3.6), drag: 0.4, kind: 'dot'
        });
      }
    }

    // 单人模式与自动演示的敌方英雄由 AI 接管；自己这一方靠鼠标 + 脑电
    var ai = h.control === 'ai';
    if (ai) aiThink(h, dt);

    var canAttack = ai ? !!h.aiAttack : (h.attackUntil > G.t);
    var foe = h.team === 0 ? G.enemy : G.player;

    // 锁定：自己这方看鼠标悬停；联机时对方的锁定由对方机器发过来
    var lock = null;
    if (!ai) {
      if (h === G.player) {
        lock = pickLockUnit(h);
        G.lock = lock;
        if (lock && !isVulnerable(lock) && G.t - G.lockWarnAt > 2.4) {
          G.lockWarnAt = G.t;
          toast('水晶塔受防御塔保护 · 先拆掉防御塔');
        }
      } else if (G.mode === 'net' && G.net.player === 1) {
        lock = unitById(G.net.peerLockId);
        if (lock && (!lock.alive || lock.team === h.team)) lock = null;
      }
    }

    if (canAttack) {
      var target = ai ? pickAttackTarget(h, foe)
        : ((lock && isVulnerable(lock)) ? lock : null);
      if (target) {
        if (dist(h, target) <= h.range + target.r) {
          if (tryAttack(h, target)) h.moving = false;
        } else if (!h.moveTarget && !ai) {
          moveTo(h, target.x, target.y, dt);
        }
      } else if (!ai && h === G.player && G.t - G.noLockHintAt > 2.6) {
        G.noLockHintAt = G.t;
        toast('先把光标悬停到目标身上锁定，再靠专注出手');
      }
    }

    if (h.moveTarget) {
      if (dist(h, h.moveTarget) < 8) h.moveTarget = null;
      else moveTo(h, h.moveTarget.x, h.moveTarget.y, dt);
    } else {
      h.moving = false;
    }
  }

  // 优先英雄，其次防御塔，最后水晶塔
  function pickAttackTarget(h, foe) {
    if (foe && foe.alive && dist(h, foe) <= h.range + foe.r) return foe;
    var best = null, bd = Infinity;
    for (var i = 0; i < G.units.length; i++) {
      var u = G.units[i];
      if (!u.alive || u.team === h.team) continue;
      if (u.kind !== 'tower' && u.kind !== 'nexus') continue;
      if (!isVulnerable(u)) continue;
      var d = dist(h, u);
      if (d <= h.range + u.r && d < bd) { bd = d; best = u; }
    }
    return best;
  }

  // 光标悬停锁定的敌方单位（英雄优先，其次防御塔 / 水晶塔）
  function pickLockUnit(h) {
    if (!G.mouse.inside) return null;
    // 镜头会跟着光标漂移，每帧用屏幕坐标反算世界坐标，光标才不会"偏离"
    var w = screenToWorld(G.mouse.sx, G.mouse.sy);
    var wx = w.x, wy = w.y;
    var best = null, bs = Infinity;
    for (var i = 0; i < G.units.length; i++) {
      var u = G.units[i];
      if (!u.alive || u.team === h.team) continue;
      var rr = u.kind === 'hero' ? 64 : (u.kind === 'tower' ? 78 : 98);
      var cy = u.y - (u.kind === 'hero' ? 58 : u.tall * 0.45);
      var d = Math.hypot(u.x - wx, cy - wy);
      if (d > rr) continue;
      var score = d + (u.kind === 'hero' ? 0 : 320);
      if (score < bs) { bs = score; best = u; }
    }
    return best;
  }

  function unitById(id) {
    if (!id) return null;
    for (var i = 0; i < G.units.length; i++) {
      if (G.units[i].id === id) return G.units[i];
    }
    return null;
  }

  /* ---------------- AI ---------------- */
  function aiThink(h, dt) {
    h.think -= dt;
    if (h.think > 0) return;
    h.think = rand(0.24, 0.4);
    h.aiAttack = false;

    var foe = h.team === 0 ? G.enemy : G.player;
    var home = BASE[h.team];
    var hpPct = h.hp / h.maxHp;

    // 血少就回城，回到泉水里回血，血满再出门
    if (hpPct < 0.32) h.retreat = true;
    else if (hpPct > 0.85) h.retreat = false;
    if (h.retreat) {
      if (dist(h, home) > 140) h.moveTarget = { x: home.x, y: home.y };
      else h.moveTarget = null;
      return;
    }

    // 附近有人：追着打
    if (foe && foe.alive && dist(h, foe) < 900) {
      var d = dist(h, foe);
      h.aiAttack = true;
      if (d > h.range + foe.r - 12) h.moveTarget = { x: foe.x, y: foe.y };
      else h.moveTarget = null;
      return;
    }

    // 对手阵亡：推塔
    var target = null, bd = Infinity;
    for (var i = 0; i < G.units.length; i++) {
      var u = G.units[i];
      if (!u.alive || u.team === h.team) continue;
      if (u.kind !== 'tower' && u.kind !== 'nexus') continue;
      if (!isVulnerable(u)) continue;
      var dd = dist(h, u);
      if (dd < bd) { bd = dd; target = u; }
    }
    if (target) {
      h.aiAttack = true;
      h.moveTarget = bd > h.range + target.r - 8 ? { x: target.x, y: target.y } : null;
    } else {
      h.moveTarget = { x: BASE[1 - h.team].x, y: BASE[1 - h.team].y };
    }
  }

  /* ---------------- 防御塔 / 水晶塔 ---------------- */
  function structureTick(s, dt) {
    s.cd -= dt;
    s.hitFlash = Math.max(0, s.hitFlash - dt);
    s.atkAnim = Math.max(0, s.atkAnim - dt * 3);
    if (!s.alive || s.cd > 0) return;

    var foe = s.team === 0 ? G.enemy : G.player;
    if (!foe || !foe.alive) return;
    if (dist(s, foe) > s.range + foe.r) return;

    s.cd = s.interval;
    s.atkAnim = 0.34;
    s.face = foe.x >= s.x ? 1 : -1;
    var dmg = s.ad;
    G.proj.push({
      x: s.x, y: s.y - s.tall * 0.72, target: foe, speed: 1800,
      dmg: dmg, src: s, ang: 0, crit: false,
      color: s.team === 0 ? '#ffd27a' : '#9fe8ff', hero: false, beam: true
    });
  }

  /* ---------------- 弹道 / 粒子 ---------------- */
  function projTick(dt) {
    for (var i = G.proj.length - 1; i >= 0; i--) {
      var p = G.proj[i];
      var tx = p.target && p.target.alive ? p.target.x : p.x;
      var ty = p.target && p.target.alive ? p.target.y - 40 : p.y;
      var d = Math.hypot(tx - p.x, ty - p.y);
      if (d < 2) { G.proj.splice(i, 1); continue; }
      var step = p.speed * dt;
      if (step >= d) {
        if (p.target && p.target.alive) {
          var dealt = dealDamage(p.target, p.dmg, p.src, p.crit);
          burst(tx, ty, p.color, p.hero ? 12 : 8, p.hero ? 210 : 160, p.hero ? 3.6 : 3);
          ring(tx, ty, p.hero ? p.color : 'rgba(255,220,150,.8)', p.hero ? 26 : 18, 0.32);
          if (p.hero) G.shake = Math.min(7, G.shake + 2.2);
        }
        G.proj.splice(i, 1);
      } else {
        p.x += (tx - p.x) / d * step;
        p.y += (ty - p.y) / d * step;
      }
    }
  }

  function fxTick(dt) {
    for (var i = G.parts.length - 1; i >= 0; i--) {
      var p = G.parts[i];
      p.life -= dt;
      if (p.life <= 0) { G.parts.splice(i, 1); continue; }
      if (p.kind === 'ring' || p.kind === 'slash') continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.drag) { p.vx -= p.vx * p.drag * dt; p.vy -= p.vy * p.drag * dt; }
    }
    for (var j = G.floats.length - 1; j >= 0; j--) {
      var f = G.floats[j];
      f.life -= dt;
      f.y += f.vy * dt;
      if (f.life <= 0) G.floats.splice(j, 1);
    }
    G.shake *= Math.pow(0.0025, dt);
    if (G.shake < 0.15) G.shake = 0;
  }

  /* ---------------- 脑电桥 ---------------- */
  function sendBridge(o) {
    if (!G.eeg.ws || G.eeg.ws.readyState !== 1) return false;
    try { G.eeg.ws.send(JSON.stringify(o)); return true; } catch (e) { return false; }
  }

  function updateWSState() {
    var s = G.eeg.status;
    el.wsState.className = '';
    if (s === 'open') { el.wsState.textContent = '已连接'; el.wsState.classList.add('ok'); }
    else if (s === 'connecting') { el.wsState.textContent = '连接中'; }
    else if (s === 'err') { el.wsState.textContent = '连接失败'; el.wsState.classList.add('err'); }
    else { el.wsState.textContent = '未连接'; }

    var src = G.diag && G.diag.source;
    var fake = s === 'open' && src && src !== 'tcp';
    el.eegConn.textContent = s === 'open'
      ? (fake ? (src === 'synth' ? '合成·演示' : (src === 'bdf' ? 'BDF·回放' : '模拟')) : '在线')
      : (s === 'connecting' ? '连接中' : '离线');
    el.eegDot.className = 'eeg-dot' + (s === 'open' ? (fake ? ' warn' : ' on') : (s === 'connecting' ? ' warn' : ''));
  }

  function bridgeConnect(url) {
    if (G.eeg.ws) {
      try { G.eeg.ws.onclose = null; G.eeg.ws.close(); } catch (e) { /* ignore */ }
      G.eeg.ws = null;
    }
    G.eeg.url = url || G.eeg.url;
    G.eeg.status = 'connecting';
    updateWSState();
    var sock;
    try { sock = new WebSocket(G.eeg.url); }
    catch (e) { G.eeg.status = 'err'; updateWSState(); return; }
    G.eeg.ws = sock;

    sock.onopen = function () {
      G.eeg.status = 'open';
      G.eeg.connected = true;
      updateWSState();
      var net = G.mode === 'net';
      var localPlayer = net && G.net.player === 2 ? 2 : 1;
      sendBridge({
        type: 'game_hello', app: 'BCI Rift 1v1', version: '3.0.0',
        players: [1, 2], actions: ['attack', 'charge', 'none'],
        freqs: { attack: 6, charge: 15 }, net: net, mode: G.mode, player: localPlayer
      });
      sendBridge({ type: 'game_mode', mode: G.mode, player: localPlayer });
      if (net) {
        sendBridge({
          type: 'net_lobby',
          room: (el.netRoom && el.netRoom.value.trim()) || G.net.room,
          name: localPlayer === 2 ? '共工 P2' : '祝融 P1'
        });
      }
      sendBridge({ type: 'diag_request' });
      startEegLoop();
      toast('解码桥已连接');
      if (el.checkModal && !el.checkModal.classList.contains('hidden')) runChecks();
    };
    sock.onmessage = function (ev) { handleBridge(ev.data); };
    sock.onerror = function () { G.eeg.status = 'err'; updateWSState(); };
    sock.onclose = function () {
      if (G.eeg.ws !== sock) return;
      G.eeg.ws = null;
      G.eeg.connected = false;
      G.eeg.status = 'err';
      updateWSState();
      if (el.checkModal && !el.checkModal.classList.contains('hidden')) runChecks();
    };
  }

  function handleBridge(raw) {
    var msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || !msg.type) return;

    if (msg.type === 'diag') {
      G.diag = msg;
      // 桥启动时带 --net host/guest，这里直接确定自己是哪一边，不必等匹配通知
      if (G.mode === 'net' && msg.net && msg.net !== 'none') {
        var id = msg.net === 'guest' ? 2 : 1;
        if (G.net.player !== id) {
          G.net.player = id;
          if (G.phase === 'playing') applyNetRole();
        }
      }
      updateWSState();
      if (el.checkModal && !el.checkModal.classList.contains('hidden')) runChecks();
      return;
    }
    if (msg.type === 'net_status') {
      handleNetStatus(msg);
      return;
    }
    if (msg.type === 'net_state') {
      applyNetState(msg);
      return;
    }
    if (msg.type === 'peer_input') {
      applyPeerInput(msg);
      return;
    }
    if (msg.type === 'selection' || msg.type === 'net_action') {
      if (G.mirror) return;
      var pid = msg.player === 2 ? 2 : 1;
      var act = (msg.action === 'attack' || msg.action === 'charge') ? msg.action : 'none';
      applyEEG(pid, act, msg.confidence);
    }
  }

  function handleNetStatus(msg) {
    var was = G.net.player;
    G.net.state = msg.state || G.net.state;
    if (msg.detail) G.net.detail = msg.detail;
    else if (msg.state === 'matched' || msg.state === 'waiting') G.net.detail = '';
    if (msg.player) G.net.player = msg.player;
    if (msg.room) G.net.room = String(msg.room);
    if (msg.peerName) G.net.peer = msg.peerName;
    G.net.matched = msg.state === 'matched';
    if (msg.state === 'peer_lost' || msg.state === 'error') {
      toast(msg.detail || '联机断开');
    }
    // 身份确认后立刻纠正桥的数据流向：加入方必须是 P2，否则本机脑电会喂给 P1
    if (G.mode === 'net' && G.net.player && G.net.player !== was) {
      if (G.eeg.status === 'open') {
        sendBridge({ type: 'game_mode', mode: 'net', player: G.net.player });
        sendBridge({
          type: 'net_lobby',
          room: el.netRoom.value.trim() || G.net.room,
          name: G.net.player === 2 ? '共工 P2' : '祝融 P1'
        });
      }
      if (G.phase === 'playing') {
        applyNetRole();
        toast('联机身份已切到 P' + G.net.player + (G.net.player === 2 ? '（加入方）' : '（主机）') + ' · ' + BUILD);
      }
    }
    updateNetState();
    if (el.checkModal && !el.checkModal.classList.contains('hidden')) runChecks();
  }

  // 联机身份可能比开局晚到：随时把「我玩谁 / 是否镜像」摆正，不用重开一局
  function applyNetRole() {
    if (G.mode !== 'net') return;
    var guest = G.net.player === 2;
    G.mirror = guest;
    G.player = guest ? G.heroes[1] : G.heroes[0];
    G.enemy = guest ? G.heroes[0] : G.heroes[1];
    G.player.moveTarget = null;
    if (el.dockImg) {
      el.dockImg.src = G.player.portrait;
      el.dockName.textContent = G.player.name;
    }
  }

  function updateNetState() {
    if (!el.netState) return;
    el.netState.className = '';
    if (G.net.matched) {
      el.netState.textContent = '已匹配 · ' + (G.net.peer || '对手') + ' · P' + (G.net.player || 1);
      el.netState.classList.add('ok');
    } else if (G.net.state === 'error') {
      el.netState.textContent = '联机失败 · 桥未开联机';
      el.netState.classList.add('err');
      el.netState.title = G.net.detail || '请改用联机主机 / 加入方脚本重启解码桥';
    } else {
      el.netState.textContent = '联机未匹配';
    }
  }

  // 主机：把权威状态广播给加入方
  function sendNetState() {
    if (G.mode !== 'net' || G.net.player === 2 || !G.net.matched) return;
    if (G.phase !== 'playing' && G.phase !== 'over') return;
    var now = performance.now();
    if (now - G.netSentAt < 100) return;
    G.netSentAt = now;
    sendBridge({
      type: 'net_state',
      t: Math.round(G.t * 100) / 100,
      kills: G.kills,
      energy: G.energy,
      ack: G.net.ackCount || 0,
      over: !!G.over,
      winner: G.winner,
      units: G.units.map(function (u) {
        return {
          id: u.id,
          x: Math.round(u.x),
          y: Math.round(u.y),
          hp: Math.round(u.hp),
          alive: u.alive ? 1 : 0,
          face: u.face,
          respawnIn: u.kind === 'hero' && !u.alive ? Math.max(0, Math.round((u.respawnAt - G.t) * 10) / 10) : 0
        };
      })
    });
  }

  // 加入方：套用主机的快照（位置做插值，避免抖动）
  function applyNetState(msg) {
    if (G.mode !== 'net' || !G.mirror) return;
    if (G.phase !== 'playing') return;
    if (typeof msg.t === 'number') G.t = Math.max(G.t, msg.t);
    if (msg.kills) G.kills = msg.kills;
    if (msg.energy) G.energy = msg.energy;
    // 主机回报"已处理多少条本机操作"，用来确认操作链路是否通了
    var ack = Number(msg.ack) || 0;
    if (ack > (G.net.hostAck || 0)) {
      if (!G.net.hostAck) toast('主机已收到你的操作');
      G.net.hostAck = ack;
    }
    (msg.units || []).forEach(function (s) {
      var u = null;
      for (var i = 0; i < G.units.length; i++) {
        if (G.units[i].id === s.id) { u = G.units[i]; break; }
      }
      if (!u) return;
      u.sx = s.x;
      u.sy = s.y;
      if (typeof s.hp === 'number') {
        if (s.hp < u.hp - 1) u.hitFlash = 0.2;
        u.hp = s.hp;
      }
      u.alive = !!s.alive;
      u.face = s.face;
      if (s.respawnIn) u.respawnAt = G.t + s.respawnIn;
    });
    if (msg.over && !G.over) {
      G.over = true;
      G.winner = msg.winner;
      endMatch();
    }
  }

  // 主机：套用加入方发来的鼠标操作（移动 / 锁定），让 B 机的手感和 A 机一致
  function applyPeerInput(msg) {
    if (G.mode !== 'net' || G.mirror || G.phase !== 'playing') return;
    var h = G.heroes[1];
    if (!h) return;
    G.net.ackCount = (G.net.ackCount || 0) + 1;
    if (msg.action === 'move') {
      if (!h.alive) return;
      if (typeof msg.x === 'number' && typeof msg.y === 'number') {
        h.moveTarget = { x: msg.x, y: msg.y };
        ring(msg.x, msg.y, 'rgba(200,170,110,.4)', 14, 0.35);
      }
    } else if (msg.action === 'lock') {
      G.net.peerLockId = Number(msg.targetId) || 0;
    }
  }

  // 加入方：本地只渲染，鼠标操作全部转给主机；锁定的目标也要同步过去
  function guestLockTick() {
    if (!G.player || !G.player.alive) {
      G.lock = null;
      guestSendLock(0);
      return;
    }
    var lock = pickLockUnit(G.player);
    G.lock = lock;
    guestSendLock(lock ? lock.id : 0);
  }

  function guestSendLock(id) {
    if (G.net.guestLockSent === id) return;
    G.net.guestLockSent = id;
    guestSendInput({ action: 'lock', targetId: id });
  }

  // 加入方所有本机操作都从这一个口子发给主机；发不出去就明确提示
  function guestSendInput(o) {
    var msg = { type: 'net_input', player: 2, action: o.action };
    if (o.x !== undefined) msg.x = o.x;
    if (o.y !== undefined) msg.y = o.y;
    if (o.targetId !== undefined) msg.targetId = o.targetId;
    var ok = sendBridge(msg);
    if (!ok && G.t - G.net.warnAt > 2.5) {
      G.net.warnAt = G.t;
      toast('联机桥没连上：这条操作发不出去');
    }
    return ok;
  }

  // 加入方：本地先跟着鼠标走一步，主机快照回来后再自动对齐
  function guestLocalMove(dt) {
    var me = G.player;
    if (!me || !me.alive || !me.moveTarget) return;
    var dx = me.moveTarget.x - me.x, dy = me.moveTarget.y - me.y;
    var d = Math.hypot(dx, dy);
    if (d < 6) {
      me.moveTarget = null;
      // 走到位了但主机快照还在原地：说明主机端没收到操作
      if (typeof me.sx === 'number' && Math.hypot(me.sx - me.x, me.sy - me.y) > 90 &&
          G.t - G.net.driftWarnAt > 6) {
        G.net.driftWarnAt = G.t;
        toast('主机没同步到这个位置：主机端的 bridge.py / moba.js 可能还是旧版');
      }
      me.sx = me.x;
      me.sy = me.y;
      return;
    }
    var step = Math.min(d, me.speed * dt);
    me.x += dx / d * step;
    me.y += dy / d * step;
    if (Math.abs(dx) > 2) me.face = dx > 0 ? 1 : -1;
    me.moving = true;
    me.runPhase += dt * 8;
  }

  // 一次解码 = 3 秒出招窗口
  function applyEEG(player, action, conf) {
    var idx = player === 2 ? 1 : 0;
    var h = G.heroes[idx];
    if (!h || G.phase !== 'playing' || G.mirror) return;

    G.eeg.lastAction = action;
    G.eeg.lastConf = typeof conf === 'number' ? conf : null;

    if (action === 'attack') {
      if (G.energy[idx] < 1) {
        G.eeg.lastAction = 'none';
        G.eeg.noneAt = G.t;
        G.stats.none++;
        if (idx === 0) toast('能量不足 · 先放松蓄能');
        return;
      }
      G.energy[idx]--;
      G.eeg.pulse[idx] = G.t + 3.1;
      G.eeg.charge[idx] = 0;
      h.attackUntil = G.t + 3.1;
      h.chargeUntil = 0;
      G.stats.attacks++;
      ring(h.x, h.y - 30, idx === 0 ? 'rgba(255,150,60,.9)' : 'rgba(120,220,255,.9)', 46, 0.4);
    } else if (action === 'charge') {
      G.energy[idx] = Math.min(RULE.ENERGY_MAX, G.energy[idx] + 1);
      G.eeg.charge[idx] = G.t + 3.1;
      G.eeg.pulse[idx] = 0;
      h.chargeUntil = G.t + 3.1;
      h.attackUntil = 0;
      G.stats.charges++;
    } else {
      G.eeg.noneAt = G.t;
      G.stats.none++;
    }
  }

  function startEegLoop() {
    if (G.eeg.timer) window.clearInterval(G.eeg.timer);
    G.eeg.timer = window.setInterval(function () {
      if (G.phase !== 'playing') return;
      if (G.mode === 'demo') return;
      if (!G.eeg.connected) return;
      G.eeg.round++;
      G.eeg.attempt++;
      G.eeg.windowStart = performance.now();
      G.eeg.waiting = true;
      var localPlayer = G.mode === 'net' && G.net.player === 2 ? 2 : 1;
      sendBridge({
        type: 'stimulus_on', round: G.eeg.round, attempt: G.eeg.attempt,
        windowMs: RULE.WINDOW_MS, t0: Date.now(),
        freqs: { attack: 6, charge: 15 },
        players: [localPlayer]
      });
    }, RULE.WINDOW_MS);
  }

  /* ---------------- 输入 ---------------- */
  function bindInput() {
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    canvas.addEventListener('mousemove', function (e) {
      G.mouse.sx = e.clientX;
      G.mouse.sy = e.clientY;
      G.mouse.inside = true;
    });
    canvas.addEventListener('mouseleave', function () { G.mouse.inside = false; });

    canvas.addEventListener('mousedown', function (e) {
      if (G.phase !== 'playing' || G.over) return;
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      var w = screenToWorld(e.clientX, e.clientY);
      var p = G.player;
      if (!p || !p.alive) return;

      // 加入方：本机先动起来，同时把指令发给主机执行
      if (G.mode === 'net' && G.net.player === 2) {
        p.moveTarget = { x: w.x, y: w.y };
        guestSendInput({ action: 'move', x: Math.round(w.x), y: Math.round(w.y) });
        ring(w.x, w.y, 'rgba(200,170,110,.55)', 18, 0.4);
        return;
      }

      var u = pickUnitAt(w.x, w.y, 78 / G.scale);
      if (u && u.team !== p.team && u.alive) {
        var ang = Math.atan2(u.y - p.y, u.x - p.x);
        var stand = p.range * 0.72 + u.r;
        p.moveTarget = { x: u.x - Math.cos(ang) * stand, y: u.y - Math.sin(ang) * stand };
        ring(u.x, u.y + 4, 'rgba(255,90,60,.7)', 42, 0.5);
        return;
      }
      p.moveTarget = { x: w.x, y: w.y };
      ring(w.x, w.y, 'rgba(200,170,110,.55)', 18, 0.4);
    });

    window.addEventListener('keydown', function (e) {
      var k = e.key.toLowerCase();
      if (k === 'escape') { closeCheck(); return; }
      if (G.phase !== 'playing') return;
      var act = k === ' ' ? 'attack' : (k === 'c' ? 'charge' : '');
      if (!act || G.mode === 'demo') return;
      if (k === ' ') e.preventDefault();
      // 加入方的按键同样交给主机执行，两边操作方式完全一致
      if (G.mirror) guestSendInput({ action: act });
      else applyEEG(G.mode === 'net' && G.net.player === 2 ? 2 : 1, act, 1);
    });
  }

  function pickUnitAt(wx, wy, radius) {
    var best = null, bd = Infinity;
    for (var i = 0; i < G.heroes.length; i++) {
      var h = G.heroes[i];
      if (!h.alive) continue;
      var d = Math.hypot(h.x - wx, h.y - 58 - wy);
      if (d < (radius || 70) && d < bd) { bd = d; best = h; }
    }
    return best;
  }

  /* ---------------- 镜头 ---------------- */
  function updateCamera(dt) {
    var p = G.player;
    var fx = p ? p.x : G.cam.x;
    var fy = p ? p.y : G.cam.y;
    var ox = 0, oy = 0;
    if (G.mouse.inside) {
      ox = clamp((G.mouse.sx - cssW / 2) * 0.22, -100, 100) / G.scale;
      oy = clamp((G.mouse.sy - cssH / 2) * 0.22, -80, 80) / G.scale;
    }
    var k = 1 - Math.exp(-7 * dt);
    G.cam.x = lerp(G.cam.x, fx + ox, k);
    G.cam.y = lerp(G.cam.y, fy + oy, k);
    clampCam();
  }

  /* ---------------- 更新 ---------------- */
  function update(dt) {
    if (G.mirror) { mirrorTick(dt); return; }

    G.t += dt;
    heroTick(G.heroes[0], dt);
    heroTick(G.heroes[1], dt);
    for (var i = 0; i < G.units.length; i++) {
      var u = G.units[i];
      if (u.kind === 'tower' || u.kind === 'nexus') structureTick(u, dt);
    }
    separate();
    projTick(dt);
    fxTick(dt);
    updateCamera(dt);
    sendNetState();

    if (G.calloutUntil && G.t > G.calloutUntil) {
      el.callout.classList.remove('show');
      G.calloutUntil = 0;
    }
  }

  // 加入方：本地先跟手，其余单位按主机快照插值；判定与伤害仍在主机
  function mirrorTick(dt) {
    guestLocalMove(dt);
    var k = 1 - Math.exp(-14 * dt);
    for (var i = 0; i < G.units.length; i++) {
      var u = G.units[i];
      // 自己这方还在本地走动时先不吃快照，避免被拉回去来回抖
      var localSelf = (u === G.player && u.moveTarget);
      if (!localSelf && typeof u.sx === 'number') {
        u.moving = Math.abs(u.sx - u.x) + Math.abs(u.sy - u.y) > 2;
        u.x = lerp(u.x, u.sx, k);
        u.y = lerp(u.y, u.sy, k);
      }
      u.hitFlash = Math.max(0, (u.hitFlash || 0) - dt);
      u.atkAnim = Math.max(0, (u.atkAnim || 0) - dt * 3);
      if (u.moving) u.runPhase += dt * 8;
    }
    fxTick(dt);
    updateCamera(dt);
    guestLockTick();
    if (G.calloutUntil && G.t > G.calloutUntil) {
      el.callout.classList.remove('show');
      G.calloutUntil = 0;
    }
  }

  /* =========================================================
     渲染
     ========================================================= */
  var LANE = [
    { x: 640, y: 1148 }, { x: 880, y: 1010 }, { x: 1060, y: 900 },
    { x: 1238, y: 792 }, { x: 1420, y: 630 }, { x: 1616, y: 456 },
    { x: 1790, y: 364 }, { x: 1962, y: 288 }
  ];

  function rrect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function shadowAt(x, y, rx, ry, a) {
    ctx.save();
    ctx.globalAlpha = a === undefined ? 0.4 : a;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function drawGround() {
    if (bgReady) {
      ctx.drawImage(bgImg, 0, 0, WORLD.w, WORLD.h);
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = 'rgba(14, 28, 40, .3)';
      ctx.fillRect(0, 0, WORLD.w, WORLD.h);
      ctx.restore();
    } else {
      var g = ctx.createLinearGradient(0, 0, WORLD.w, WORLD.h);
      g.addColorStop(0, '#12301f');
      g.addColorStop(.5, '#0a1d26');
      g.addColorStop(1, '#0b2a38');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, WORLD.w, WORLD.h);
    }

    // 中路光带
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(LANE[0].x, LANE[0].y);
    for (var i = 1; i < LANE.length; i++) ctx.lineTo(LANE[i].x, LANE[i].y);
    ctx.strokeStyle = 'rgba(214, 196, 158, .08)';
    ctx.lineWidth = 180;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 214, 176, .05)';
    ctx.lineWidth = 104;
    ctx.stroke();
    ctx.restore();

    // 草丛
    BUSHES.forEach(function (b) {
      var gr = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, b.r);
      gr.addColorStop(0, 'rgba(34, 82, 44, .5)');
      gr.addColorStop(1, 'rgba(18, 50, 30, .04)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.ellipse(b.x, b.y, b.r, b.r * 0.7, 0, 0, TAU);
      ctx.fill();
    });

    // 基地光
    [0, 1].forEach(function (team) {
      var c = NEXUS_POS[team];
      var col = team === 0 ? '255,132,58' : '86,204,255';
      var rg = ctx.createRadialGradient(c.x, c.y, 24, c.x, c.y, 320);
      rg.addColorStop(0, 'rgba(' + col + ', .3)');
      rg.addColorStop(.55, 'rgba(' + col + ', .09)');
      rg.addColorStop(1, 'rgba(' + col + ', 0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 320, 0, TAU);
      ctx.fill();
    });
  }

  function drawHeroBar(h) {
    var w = 92, top = h.y - 150;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.62)';
    ctx.fillRect(h.x - w / 2 - 2, top - 2, w + 4, 11);
    var pct = clamp(h.hp / h.maxHp, 0, 1);
    var grad = ctx.createLinearGradient(h.x - w / 2, 0, h.x + w / 2, 0);
    if (h.team === 0) { grad.addColorStop(0, '#1b8f4d'); grad.addColorStop(1, '#5cf08f'); }
    else { grad.addColorStop(0, '#1d6fbe'); grad.addColorStop(1, '#7fc4ff'); }
    ctx.fillStyle = grad;
    ctx.fillRect(h.x - w / 2, top, w * pct, 7);
    ctx.strokeStyle = 'rgba(200,170,110,.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(h.x - w / 2 - 1.5, top - 1.5, w + 3, 10);
    // 能量
    var e = G.energy[h.team];
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(h.x - w / 2, top + 9, w, 4);
    for (var i = 0; i < RULE.ENERGY_MAX; i++) {
      ctx.fillStyle = i < e ? (h.team === 0 ? '#f5d68c' : '#9fe0ff') : 'rgba(255,255,255,.14)';
      ctx.fillRect(h.x - w / 2 + i * (w / RULE.ENERGY_MAX) + 1, top + 9, w / RULE.ENERGY_MAX - 2, 4);
    }
    ctx.restore();
  }

  function drawHero(h) {
    var H = 150, W = H * 0.5625;
    var moving = h.moving && h.alive;
    var bob = moving ? Math.sin(h.runPhase * 2) * 3.4 : Math.sin(G.t * 1.7 + h.id) * 1.2;
    var lean = moving ? Math.sin(h.runPhase * 2) * 0.03 : 0;
    var lunge = h.atkAnim > 0 ? Math.sin((1 - h.atkAnim / 0.3) * Math.PI) * 16 : 0;

    shadowAt(h.x, h.y + 4, 36, 12, 0.46);

    // 队伍地环
    ctx.save();
    ctx.strokeStyle = h.team === 0 ? 'rgba(255,140,60,.55)' : 'rgba(90,210,255,.55)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.ellipse(h.x, h.y + 4, 38, 14, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();

    if (!h.alive) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = '#2a3644';
      rrect(h.x - 26, h.y - 16, 52, 16, 5);
      ctx.fill();
      ctx.restore();
      return;
    }

    // 蓄力光环
    if (h.chargeUntil > G.t) {
      var pulse = 0.5 + Math.sin(G.t * 9) * 0.22;
      var rg = ctx.createRadialGradient(h.x, h.y - 40, 10, h.x, h.y - 40, 96);
      rg.addColorStop(0, 'rgba(' + h.glam + ',' + (0.4 * pulse) + ')');
      rg.addColorStop(1, 'rgba(' + h.glam + ',0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(h.x, h.y - 40, 96, 0, TAU);
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = 'rgba(' + h.glam + ',' + (0.5 + pulse * 0.4) + ')';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(h.x, h.y + 2, 44 + Math.sin(G.t * 6) * 5, 16, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // 皮肤立绘
    ctx.save();
    ctx.translate(h.x + h.face * lunge, h.y - H * 0.94 + bob * 0.7);
    ctx.scale(h.face, 1);
    ctx.rotate(lean);
    if (skinReady[h.team]) {
      ctx.drawImage(skinImg[h.team], -W / 2, 0, W, H);
    } else {
      ctx.fillStyle = h.color;
      ctx.beginPath();
      ctx.ellipse(0, H * 0.5, W * 0.34, H * 0.4, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // 受击/出招闪光
    if (h.hitFlash > 0) {
      ctx.save();
      ctx.globalAlpha = h.hitFlash * 2.2;
      ctx.fillStyle = 'rgba(255,255,255,.65)';
      ctx.beginPath();
      ctx.ellipse(h.x, h.y - 66, 40, 62, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    drawHeroBar(h);
  }

  function drawTower(t) {
    var x = t.x, y = t.y;
    var teamCol = t.team === 0 ? '#ff9a4a' : '#66ccff';
    shadowAt(x, y + 6, 62, 23, 0.48);

    if (!t.alive) {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = 'rgba(24,30,38,.92)';
      ctx.beginPath();
      for (var i = 0; i < 8; i++) {
        var a = Math.PI / 8 + i * Math.PI / 4;
        var rr = 48 + (i % 2 ? 6 : -6);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * 0.52);
      }
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(58,50,44,.9)';
      for (var k = 0; k < 6; k++) {
        var kk = k * 1.9 + t.id;
        ctx.beginPath();
        ctx.arc(Math.cos(kk) * 30, Math.sin(kk) * 16 + 4, 7 + (k % 3) * 2, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    ctx.save();
    ctx.translate(x, y);

    // 八边形石座
    ctx.beginPath();
    for (var i2 = 0; i2 < 8; i2++) {
      var a2 = Math.PI / 8 + i2 * Math.PI / 4;
      ctx.lineTo(Math.cos(a2) * 56, Math.sin(a2) * 56 * 0.52);
    }
    ctx.closePath();
    var bg = ctx.createLinearGradient(0, -24, 0, 24);
    bg.addColorStop(0, '#33404c');
    bg.addColorStop(1, '#0e161e');
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,170,110,.6)';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // 底座符文
    ctx.strokeStyle = t.team === 0 ? 'rgba(255,140,60,.55)' : 'rgba(95,201,255,.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 38, 18, 0, 0, TAU);
    ctx.stroke();

    // 柱身
    var col = ctx.createLinearGradient(-26, 0, 26, 0);
    col.addColorStop(0, '#18222c');
    col.addColorStop(.45, '#3d4b57');
    col.addColorStop(.55, '#2b3742');
    col.addColorStop(1, '#121a22');
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(-26, 0);
    ctx.lineTo(-17, -118);
    ctx.lineTo(17, -118);
    ctx.lineTo(26, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,170,110,.3)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 支柱
    ctx.strokeStyle = 'rgba(170,160,140,.32)';
    ctx.lineWidth = 3;
    [-15, -5, 5, 15].forEach(function (px) {
      ctx.beginPath();
      ctx.moveTo(px * 0.86, -10);
      ctx.lineTo(px, -114);
      ctx.stroke();
    });

    // 顶部平台
    ctx.fillStyle = '#2b3742';
    ctx.beginPath();
    ctx.moveTo(-22, -118);
    ctx.lineTo(-15, -134);
    ctx.lineTo(15, -134);
    ctx.lineTo(22, -118);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,170,110,.45)';
    ctx.stroke();

    // 金色环与能量槽
    ctx.strokeStyle = 'rgba(200,170,110,.55)';
    ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.ellipse(0, -114, 18, 7, 0, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, -18, 26, 10, 0, 0, TAU); ctx.stroke();
    ctx.fillStyle = t.team === 0 ? 'rgba(255,150,70,.5)' : 'rgba(110,215,255,.5)';
    ctx.fillRect(-3, -112, 6, 92);
    ctx.fillStyle = 'rgba(255,255,255,.28)';
    ctx.fillRect(-1, -112, 2, 92);

    // 悬浮水晶
    var bobT = Math.sin(G.t * 1.6 + t.id) * 5;
    ctx.save();
    ctx.translate(0, -166 + bobT);
    var glow = ctx.createRadialGradient(0, 0, 2, 0, 0, 56);
    glow.addColorStop(0, t.team === 0 ? 'rgba(255,170,90,.65)' : 'rgba(120,215,255,.65)');
    glow.addColorStop(1, 'rgba(255,170,90,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, TAU);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, -30);
    ctx.lineTo(16, 0);
    ctx.lineTo(0, 30);
    ctx.lineTo(-16, 0);
    ctx.closePath();
    var cg = ctx.createLinearGradient(-16, -30, 16, 30);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(.4, teamCol);
    cg.addColorStop(1, t.team === 0 ? '#7a2c05' : '#0a4a70');
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.7)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,.8)';
    ctx.beginPath();
    ctx.moveTo(0, -22);
    ctx.lineTo(6, 0);
    ctx.lineTo(0, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 受击闪白
    if (t.hitFlash > 0) {
      ctx.save();
      ctx.globalAlpha = t.hitFlash * 3;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.moveTo(-24, 0);
      ctx.lineTo(-16, -118);
      ctx.lineTo(16, -118);
      ctx.lineTo(24, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    drawStructureBar(t, 104, 204);
  }

  function drawNexus(n) {
    var x = n.x, y = n.y;
    var teamCol = n.team === 0 ? '#ff9a4a' : '#66ccff';
    shadowAt(x, y + 8, 80, 28, 0.5);

    if (!n.alive) {
      ctx.save();
      ctx.globalAlpha = 0.7;
      ctx.fillStyle = '#1a2028';
      ctx.beginPath();
      ctx.ellipse(x, y, 62, 26, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
      return;
    }

    // 旋转能量环
    ctx.save();
    for (var i = 0; i < 2; i++) {
      var rot = G.t * (i ? -0.6 : 0.8) + i;
      ctx.strokeStyle = i ? 'rgba(255,255,255,.16)' : (n.team === 0 ? 'rgba(255,150,70,.32)' : 'rgba(110,210,255,.32)');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, y - 8, 78 + i * 14, 32 + i * 7, Math.sin(rot) * 0.25, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();

    // 基座
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    for (var k = 0; k < 10; k++) {
      var a = Math.PI / 10 + k * Math.PI / 5;
      ctx.lineTo(Math.cos(a) * 74, Math.sin(a) * 74 * 0.5);
    }
    ctx.closePath();
    var g0 = ctx.createLinearGradient(0, -32, 0, 32);
    g0.addColorStop(0, '#40505e');
    g0.addColorStop(1, '#18222c');
    ctx.fillStyle = g0;
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,170,110,.62)';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // 基座能量盘
    var disc = ctx.createRadialGradient(0, 0, 4, 0, 0, 54);
    disc.addColorStop(0, n.team === 0 ? 'rgba(255,170,90,.5)' : 'rgba(120,215,255,.5)');
    disc.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.ellipse(0, 0, 54, 24, 0, 0, TAU);
    ctx.fill();
    ctx.restore();

    // 主水晶
    ctx.save();
    ctx.translate(x, y - 96 + Math.sin(G.t * 1.4) * 6);
    var glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 96);
    glow.addColorStop(0, n.team === 0 ? 'rgba(255,170,90,.6)' : 'rgba(120,215,255,.6)');
    glow.addColorStop(1, 'rgba(120,215,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 96, 0, TAU);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, -58);
    ctx.lineTo(27, 0);
    ctx.lineTo(0, 58);
    ctx.lineTo(-27, 0);
    ctx.closePath();
    var cg = ctx.createLinearGradient(-27, -58, 27, 58);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(.42, teamCol);
    cg.addColorStop(1, n.team === 0 ? '#7a2c05' : '#083a58');
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.72)';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,.82)';
    ctx.beginPath();
    ctx.moveTo(0, -44);
    ctx.lineTo(11, 0);
    ctx.lineTo(0, 16);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    drawStructureBar(n, 128, 196);
  }

  function drawStructureBar(s, w, topOffset) {
    var top = s.y - topOffset;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.66)';
    ctx.fillRect(s.x - w / 2 - 2, top - 2, w + 4, 12);
    var pct = clamp(s.hp / s.maxHp, 0, 1);
    var g = ctx.createLinearGradient(s.x - w / 2, 0, s.x + w / 2, 0);
    g.addColorStop(0, s.team === 0 ? '#1b8f4d' : '#1d6fbe');
    g.addColorStop(1, s.team === 0 ? '#5cf08f' : '#7fc4ff');
    ctx.fillStyle = g;
    ctx.fillRect(s.x - w / 2, top, w * pct, 8);
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    for (var i = 1; i < 5; i++) ctx.fillRect(s.x - w / 2 + w / 5 * i, top, 1, 8);
    if (!isVulnerable(s)) {
      ctx.strokeStyle = 'rgba(200,170,110,.9)';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(s.x - w / 2 - 1.5, top - 1.5, w + 3, 11);
    }
    ctx.restore();
  }

  function drawProjectiles() {
    for (var i = 0; i < G.proj.length; i++) {
      var p = G.proj[i];
      var ang = Math.atan2((p.target ? p.target.y - 40 : p.y) - p.y, (p.target ? p.target.x : p.x) - p.x);
      ctx.save();
      if (p.hero) {
        ctx.translate(p.x, p.y);
        ctx.rotate(ang);
        var grd = ctx.createLinearGradient(-30, 0, 16, 0);
        grd.addColorStop(0, 'rgba(255,255,255,0)');
        grd.addColorStop(.55, p.color);
        grd.addColorStop(1, '#ffffff');
        ctx.strokeStyle = grd;
        ctx.lineWidth = 7;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, 20, -0.85, 0.85);
        ctx.stroke();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = 'rgba(255,255,255,.95)';
        ctx.beginPath();
        ctx.arc(0, 0, 20, -0.7, 0.7);
        ctx.stroke();
      } else {
        var g2 = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.beam ? 18 : 12);
        g2.addColorStop(0, '#fff');
        g2.addColorStop(.4, p.color);
        g2.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.beam ? 18 : 12, 0, TAU);
        ctx.fill();
        if (p.beam) {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 5;
          ctx.globalAlpha = 0.8;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.target ? p.target.x : p.x, p.target ? p.target.y - 40 : p.y);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  function drawParticles() {
    for (var i = 0; i < G.parts.length; i++) {
      var p = G.parts[i];
      var a = clamp(p.life / p.max, 0, 1);
      if (p.kind === 'ring') {
        var t = 1 - a;
        ctx.save();
        ctx.globalAlpha = a * 0.85;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3 * a + 0.6;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.size * (0.35 + t), p.size * (0.16 + t * 0.45), 0, 0, TAU);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      if (p.kind === 'slash') {
        var g = 1 - a;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.ang);
        ctx.globalAlpha = a;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 8 * a + 1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (0.7 + g * 0.5), -1.0 + g * 0.3, 1.0 + g * 0.3);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.lineWidth = 2.4 * a;
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (0.7 + g * 0.5), -0.85 + g * 0.3, 0.85 + g * 0.3);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      ctx.save();
      ctx.globalAlpha = a * 0.92;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * a + 0.7, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawFloaters() {
    for (var i = 0; i < G.floats.length; i++) {
      var f = G.floats[i];
      var a = clamp(f.life / f.max, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = '600 ' + f.size + 'px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(0,0,0,.8)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }

  // 锁定目标标记
  function drawLockMark(u) {
    var rx = u.kind === 'hero' ? 46 : u.r + 6;
    var ry = rx * 0.37;
    var pulse = 0.6 + Math.sin(G.t * 8) * 0.3;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,90,60,' + pulse + ')';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(u.x, u.y + 6, rx, ry, 0, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,196,130,.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(u.x, u.y + 6, rx + 8, ry + 5, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  function drawWorld() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#02080d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    var shx = G.shake ? rand(-G.shake, G.shake) : 0;
    var shy = G.shake ? rand(-G.shake, G.shake) : 0;
    var s = G.scale * dpr;
    ctx.setTransform(
      s, 0, 0, s,
      (cssW / 2 - G.cam.x * G.scale) * dpr + shx,
      (cssH / 2 - G.cam.y * G.scale) * dpr + shy
    );

    drawGround();

    var list = G.units.slice().sort(function (a, b) {
      if (a.y !== b.y) return a.y - b.y;
      return a.id - b.id;
    });
    for (var i = 0; i < list.length; i++) {
      var u = list[i];
      if (u.kind === 'hero') drawHero(u);
      else if (u.kind === 'tower') drawTower(u);
      else if (u.kind === 'nexus') drawNexus(u);
    }

    drawProjectiles();
    drawParticles();
    drawFloaters();
    if (G.lock && G.lock.alive) drawLockMark(G.lock);
  }

  /* =========================================================
     HUD
     ========================================================= */
  function buildPips() {
    if (el.dockPips.children.length) return;
    for (var i = 0; i < RULE.ENERGY_MAX; i++) {
      var d = document.createElement('i');
      el.dockPips.appendChild(d);
    }
  }

  function updateHud() {
    var p = G.player, e = G.enemy;
    if (!p) return;

    el.hp[0].style.width = (clamp(p.hp / p.maxHp, 0, 1) * 100) + '%';
    el.hpT[0].textContent = Math.ceil(p.hp);
    el.hp[1].style.width = (clamp(e.hp / e.maxHp, 0, 1) * 100) + '%';
    el.hpT[1].textContent = Math.ceil(e.hp);

    el.kill[0].textContent = G.kills[0];
    el.kill[1].textContent = G.kills[1];
    el.clock.textContent = fmtClock(G.t);

    el.dockHp.style.width = (clamp(p.hp / p.maxHp, 0, 1) * 100) + '%';
    el.dockHpT.textContent = Math.ceil(p.hp) + ' / ' + Math.round(p.maxHp);

    var pips = el.dockPips.children;
    for (var i = 0; i < pips.length; i++) {
      pips[i].className = i < G.energy[0] ? 'on' : '';
    }

    var ee = G.eeg;
    var state = '待 命', cls = '';
    if (G.mode === 'demo') state = '自动演示';
    else if (p.attackUntil > G.t) { state = '专 注'; cls = 'attack'; }
    else if (p.chargeUntil > G.t) { state = '放 松'; cls = 'charge'; }
    else if (G.t - ee.noneAt < 1.0) { state = '未识别'; cls = 'none'; }
    else if (ee.connected) state = '等 待';
    else state = '未 连 接';
    el.eegState.className = 'eeg-state ' + cls;
    el.eegState.textContent = state;

    if (p.attackUntil > G.t) el.eegBar.style.width = (clamp((p.attackUntil - G.t) / 3.1, 0, 1) * 100) + '%';
    else if (p.chargeUntil > G.t) el.eegBar.style.width = (clamp((p.chargeUntil - G.t) / 3.1, 0, 1) * 100) + '%';
    else if (ee.waiting) el.eegBar.style.width = (clamp((performance.now() - ee.windowStart) / RULE.WINDOW_MS, 0, 1) * 100) + '%';
    else el.eegBar.style.width = '0%';

    el.skAttack.classList.toggle('active', p.attackUntil > G.t);
    el.skAttack.classList.toggle('empty', G.energy[0] < 1);
    el.skCharge.classList.toggle('active', p.chargeUntil > G.t);

    if (!p.alive) {
      el.deathVeil.classList.add('show');
      el.deathTimer.textContent = Math.max(0, Math.ceil(p.respawnAt - G.t));
    } else {
      el.deathVeil.classList.remove('show');
    }
  }

  /* =========================================================
     流程
     ========================================================= */
  function showStart() {
    G.phase = 'idle';
    el.startScreen.classList.remove('hidden');
    el.endScreen.classList.add('hidden');
    el.deathVeil.classList.remove('show');
    el.callout.classList.remove('show');
  }

  function startMatch() {
    matchToken++;
    closeCheck();
    buildWorld();
    el.startScreen.classList.add('hidden');
    el.endScreen.classList.add('hidden');
    el.deathVeil.classList.remove('show');
    el.callout.classList.remove('show');

    // 联机角色：主机玩 P1，加入方玩 P2（画面镜像主机权威状态）
    var role = 'local';
    if (G.mode === 'net') {
      applyNetRole();
      role = G.mirror ? 'guest' : 'host';
    }
    // 单人模式与自动演示由 AI 接管敌方；联机模式两边都是真人
    G.player.control = G.mode === 'demo' ? 'ai' : 'eeg';
    G.enemy.control = (G.mode === 'demo' || G.mode === 'ws') ? 'ai' : 'eeg';

    el.dockImg.src = G.player.portrait;
    el.dockName.textContent = G.player.name;
    G.cam.x = G.player.x;
    G.cam.y = G.player.y;

    G.phase = 'playing';
    G.eeg.round = 0;
    G.eeg.attempt = 0;
    G.eeg.waiting = false;
    G.eeg.noneAt = -9;
    G.net.peerLockId = 0;
    G.net.guestLockSent = -1;
    G.net.ackCount = 0;
    G.net.hostAck = 0;
    clampCam();
    updateHud();

    if (G.mode === 'demo') callout('自 动 演 示', '双方 AI 对战', '');
    else if (role === 'guest') callout('战 斗 开 始', '加入方 · 画面镜像主机', '');
    else callout('战 斗 开 始', G.mode === 'net' ? '等待双方脑电信号' : '悬停锁定 · 专注出手 · 回泉水回血', '');

    if (G.mode === 'net') {
      toast('联机 ' + (G.mirror ? '加入方 P2 · 镜像端' : '主机 P1') + ' · ' + BUILD);
    }
  }

  function endMatch() {
    G.phase = 'over';
    if (G.mode === 'net' && G.net.player === 1) { G.netSentAt = 0; sendNetState(); }
    var token = matchToken;
    window.setTimeout(function () {
      if (token !== matchToken) return;
      showEnd();
    }, 1500);
  }

  function showEnd() {
    var win = G.winner === G.player.team;
    el.endTitle.textContent = win ? '胜 利' : '失 败';
    el.endTitle.className = win ? 'win' : 'lose';
    el.endSub.textContent = win ? '敌方水晶塔已被摧毁' : '我方水晶塔被摧毁';

    var towerDead = 0, nexusDead = 0;
    G.units.forEach(function (u) {
      if (u.team === G.player.team) return;
      if (u.kind === 'tower' && !u.alive) towerDead = 1;
      if (u.kind === 'nexus' && !u.alive) nexusDead = 1;
    });
    var cells = [
      ['击杀', G.kills[0]],
      ['阵亡', G.kills[1]],
      ['对局时长', fmtClock(G.t)],
      ['攻击窗口', G.stats.attacks],
      ['蓄能窗口', G.stats.charges],
      ['推塔', (towerDead + nexusDead) + ' / 2']
    ];
    el.endStats.innerHTML = cells.map(function (c) {
      return '<div class="end-stat"><b>' + c[1] + '</b><span>' + c[0] + '</span></div>';
    }).join('');
    el.endScreen.classList.remove('hidden');
  }

  /* =========================================================
     主循环
     ========================================================= */
  function frame(ts) {
    rafId = requestAnimationFrame(frame);
    var dt = (ts - lastFrame) / 1000;
    lastFrame = ts;
    if (!isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(dt, 0.05);

    if (G.phase === 'playing') update(dt);
    else { fxTick(dt * 0.6); updateCamera(dt); }

    drawWorld();

    var now = performance.now();
    if (now - lastHud > 80) { lastHud = now; updateHud(); }
  }

  /* =========================================================
     初始化
     ========================================================= */
  /* ---------------- 开始前检查（沿用旧版版式与内容） ---------------- */
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function sourceName(s) {
    return { tcp: 'TCP 转发（MultiDevice）', bdf: 'BDF 文件', synth: '合成脑电', sim: '模拟' }[s] || (s || '未知');
  }

  function fmtNum(v, d) {
    if (v === undefined || v === null || !isFinite(v)) return '—';
    return Number(v).toFixed(d === undefined ? 3 : d);
  }

  function fmtConf(v) {
    if (v === undefined || v === null || !isFinite(v)) return '—';
    return Math.round(v * 100) + '%';
  }

  function actionText(a) {
    return a === 'attack' ? '专注·攻击' : (a === 'charge' ? '放松·蓄能' : '未识别');
  }

  function checkRow(state, label, value, tip) {
    return '<div class="check-row ' + state + '">' +
      '<span class="check-dot"></span>' +
      '<span class="check-label">' + escHtml(label) + '</span>' +
      '<span class="check-value">' + escHtml(value) + '</span>' +
      (tip ? '<span class="check-tip">' + escHtml(tip) + '</span>' : '') +
      '</div>';
  }

  // 本机负责的玩家：联机时先看身份，身份还没到时用桥的诊断推断，避免把 P2 看成 P1
  function localPlayerId() {
    if (G.mode !== 'net') return 1;
    if (G.net.player === 1 || G.net.player === 2) return G.net.player;
    var d = G.diag || {};
    if (d.net === 'guest') return 2;
    if (d.net === 'host') return 1;
    if (d.streamPlayer === 1 || d.streamPlayer === 2) return d.streamPlayer;
    if (d.gamePlayer === 1 || d.gamePlayer === 2) return d.gamePlayer;
    return 1;
  }

  function localPlayers() {
    return G.mode === 'net' ? [localPlayerId()] : [1];
  }

  function modeLabel() {
    return G.mode === 'demo' ? '自动演示' : (G.mode === 'net' ? '联机脑电对战' : '单人脑电');
  }

  function runChecks() {
    if (!el.checkGrid) return;
    var d = G.diag;
    var wsOk = G.eeg.status === 'open';
    var rows = [];

    rows.push(checkRow(wsOk ? 'ok' : (G.eeg.status === 'connecting' ? 'warn' : 'bad'),
      '游戏 ↔ 算法桥',
      wsOk ? '已连接' : (G.eeg.status === 'connecting' ? '连接中…' : '未连接'),
      wsOk ? '' : '点下方“连接 / 重连”'));

    if (G.mode === 'demo') {
      rows.push(checkRow('ok', '对局模式', '自动演示 · 双方 AI', '自动演示不读取脑电，可直接开始'));
      el.checkGrid.innerHTML = rows.join('');
      el.checkOverall.textContent = '自动演示模式：直接开始即可';
      el.checkOverall.className = 'check-overall warn';
      el.checkHint.textContent = '自动演示不读取脑电；要看脑电解码请选“单人脑电”。';
      G.checkReady = true;
      G.checkSource = 'demo';
      return;
    }

    if (!d) {
      el.checkGrid.innerHTML = rows.join('');
      el.checkOverall.textContent = wsOk ? '已连接，等待桥上报诊断…' : '算法桥未连接';
      el.checkOverall.className = 'check-overall ' + (wsOk ? 'warn' : 'bad');
      el.checkHint.textContent = '桥启动后会自动上报；若一直没数据，先看 MultiDevice 是否已开始转发。';
      G.checkReady = false;
      G.checkSource = '';
      return;
    }

    var src = d.source;
    var realSrc = src === 'tcp';
    var srcState = realSrc ? 'ok' : (src === 'bdf' ? 'warn' : 'bad');
    var srcTip = '';
    if (!d.version) srcTip = '这个桥不是最新代码：关掉旧窗口重新启动';
    else if (src === 'synth') srcTip = '这是程序生成的合成脑电，不是脑电帽数据；真实实验请用 --source tcp 启动';
    else if (src === 'sim') srcTip = '当前是 --source sim 纯模拟，会替 P1 随机出招，不能用于实验';
    else if (src === 'bdf') srcTip = 'BDF 是离线回放，可以验证链路，但不是实时脑电';
    rows.push(checkRow(srcState,
      '数据源',
      (src === 'synth' ? '合成脑电（自检信号，不是真实脑电）' : sourceName(src))
      + (d.streamPlayer ? ' · 本机数据 → P' + d.streamPlayer : '')
      + ' · ' + (d.version ? '桥 ' + d.version : '桥版本未知（旧进程）'),
      srcTip));
    if (!realSrc) {
      rows.push(checkRow('bad', '真实脑电接入',
        '未接入：当前没有脑电帽数据',
        src === 'synth'
          ? '界面上的波形与判决来自合成信号，只能用于自检；接设备后改用“启动_解码桥_单人脑电.bat”'
          : '请确认 MultiDevice 已转发，且桥用 --source tcp 启动'));
    }

    (d.tcp || []).forEach(function (t) {
      var ok = t.clients > 0 && (t.frames > 0 || t.packets > 0);
      var detail = '';
      if (t.types && Object.keys(t.types).length) detail = '类型 ' + Object.keys(t.types).join('/');
      if (t.lens && t.lens.length) detail += (detail ? ' · ' : '') + '载荷 ' + t.lens.join('/') + 'B';
      var derr = t.decodeErrors || t.cbErrors || 0;
      var tip = '';
      if (t.clients === 0) tip = 'MultiDevice 没有连入这个端口';
      else if (t.packets === 0) tip = '已连入但收不到完整数据包：检查转发格式/帧头/校验和';
      else if (derr) tip = '解析报错 ' + derr + ' 次：' + (t.lastError || '看桥控制台堆栈');
      else if (!t.frames) {
        if (t.short) tip = '有 ' + t.short + ' 个包载荷不足 3 字节，不是 24bit 采样格式：' + detail;
        else if (t.mismatch) tip = '有 ' + t.mismatch + ' 个包通道数对不上被跳过：' + detail;
        else tip = '包能收到但没有采样点：' + (detail || '检查包类型/包长');
      }
      else if (t.frames > 0 && !t.delivered) tip = '解析出帧但没送进解码：看桥控制台的报错';
      else if (t.bad > 50) tip = '坏包较多：检查字节序/校验和/包长';
      rows.push(checkRow(ok ? 'ok' : 'bad', '转发端口 ' + t.port,
        '客户端 ' + t.clients + ' · 包 ' + t.packets + ' · 坏包 ' + t.bad
        + ' · ' + t.rate + ' 帧/秒 · 解析 ' + (t.frames || 0) + ' 帧'
        + ' · 送入 ' + (t.delivered || 0) + ' 帧'
        + ' · ' + (t.channels ? t.channels + ' 通道' : '通道未判定')
        + (t.width ? ' · ' + (t.width * 8) + 'bit' + (t.endian === 'little' ? '小端' : '大端') : '')
        + (t.calScore ? ' · 连续性 ' + t.calScore : ''), tip));
    });

    rows.push(checkRow(d.paradigm === 'state' ? 'ok' : 'warn', '解码范式',
      d.paradigm === 'state' ? '放松 / 专注（单人脑电）'
        : (d.paradigm ? 'SSVEP 备用范式（' + d.paradigm + '）' : '未知'),
      d.paradigm === 'state' ? '' : '单人脑电请用 python bridge.py --paradigm state 启动'));

    var w = d.window;
    rows.push(checkRow('ok', '判定窗口',
      w
        ? ('第 ' + (w.round || 0) + ' 轮 · 第 ' + (w.attempt || 0) + ' 次 · '
          + fmtNum((w.windowMs || RULE.WINDOW_MS) / 1000, 1) + ' 秒 · ' + (w.done ? '已结束' : '进行中'))
        : '3 秒 / 次 · 等待第一次判定',
      ''));

    rows.push(checkRow('ok', '出招与能量',
      '模式 ' + modeLabel() + ' · 初始能量 ' + RULE.ENERGY_START + '/' + RULE.ENERGY_MAX
      + ' · 专注攻击 -1 · 放松蓄能 +1 · 光标悬停锁定（识别到专注才出手）'
      + ' · 攻击窗口 ' + G.stats.attacks
      + ' · 蓄能窗口 ' + G.stats.charges, ''));

    localPlayers().forEach(function (p) {
      var ps = (d.players || {})[String(p)] || {};
      var live = ps.frames > 0 && ps.age !== null && ps.age !== undefined && ps.age < 3;
      var dropTxt = ps.drops ? ' · 丢弃 ' + ps.drops + ' 帧' + (ps.lastDrop ? '（' + ps.lastDrop + '）' : '') : '';
      rows.push(checkRow(live ? 'ok' : 'bad',
        'P' + p + ' ' + HEROES[p - 1].name + ' 数据流' + (G.mode === 'net' ? '（本机）' : '')
        + (d.source && d.source !== 'tcp' ? '（' + (d.source === 'synth' ? '合成' : sourceName(d.source)) + '）' : ''),
        live ? (ps.frames + ' 帧 · ' + ps.fs + ' Hz · ' + ps.channels + ' 通道 · 最后 ' + ps.age + 's 前' + dropTxt)
          : ('无新数据' + (ps.age !== null && ps.age !== undefined ? ' · 最后 ' + ps.age + 's 前' : '') + dropTxt),
        live ? '' : ((d.streamPlayer && d.streamPlayer !== p)
          ? '本机数据当前送往 P' + d.streamPlayer + '，这页看的是 P' + p + '：把页面模式与桥角色对齐'
          : '检查 MultiDevice 转发、端口和采样率')));

      var sigOk = !!ps.finite && ps.rms > 1e-9;
      var near = (ps.peak || 0) >= 8000000;
      rows.push(checkRow(sigOk ? 'ok' : 'warn', 'P' + p + ' 信号幅度',
        'RMS ' + (ps.rms === undefined ? '—' : ps.rms) + ' · 峰值 ' + (ps.peak === undefined ? '—' : ps.peak),
        !sigOk ? '信号接近 0：检查电极/阻抗/增益或转发格式（仅提示，不拦截）' : ''));

      rows.push(checkRow('ok', 'P' + p + ' 量程',
        near ? '接近 24bit 上限（仅提示，不拦截）' : '正常',
        near ? '峰值偏高（电极偏置/增益），不影响相对功率解码；想更稳可把增益调小一档' : ''));

      rows.push(checkRow(ps.baseReady ? 'ok' : 'warn', 'P' + p + ' 静息态基线',
        ps.baseReady
          ? ('已固定 α 相对功率 ' + fmtNum(ps.base, 3) + '（全程不再变化）')
          : ('采集中 ' + fmtNum(ps.restProgress, 1) + '/' + fmtNum(ps.restSeconds, 0) + ' 秒 · 先闭眼放松'),
        ps.baseReady ? '' : '开局先安静放松 10 秒，桥用这 10 秒的 alpha 定基线，之后全程固定、不再漂移'));

      var dec = (d.decode || {})[String(p)];
      if (dec) {
        var note = '';
        if (dec.accepted && dec.action === 'attack' && (G.energy[p - 1] || 0) < 1) {
          note = '（当前 0 能量，本次攻击不会触发）';
        }
        var stateTxt = '';
        if (dec.paradigm === 'state' && dec.state) {
          stateTxt = ' · α/基线 ' + fmtNum(dec.state.ratio) + ' · 专注 ' + fmtNum(dec.state.focus, 0) + '%'
            + ' · 放松 ' + fmtNum(dec.state.relax, 0) + '%';
        }
        rows.push(checkRow(dec.accepted ? 'ok' : 'bad', 'P' + p + ' 最近解码',
          (dec.accepted ? '识别为 ' + actionText(dec.action) : '未识别')
          + ' · 置信度 ' + fmtConf(dec.confidence)
          + stateTxt
          + (dec.reason ? ' · ' + dec.reason : '') + note,
          dec.accepted ? '' : '本次不出招；若一直无法识别，先看实时状态与信号幅度'));
      } else {
        rows.push(checkRow('warn', 'P' + p + ' 最近解码', '还没有判决记录', '第一次判定后这里会显示'));
      }

      var lv = (d.live || {})[String(p)];
      if (lv && !lv.error) {
        if (lv.paradigm === 'state') {
          rows.push(checkRow(lv.accepted ? 'ok' : 'warn', 'P' + p + ' 实时状态（最近3秒）'
            + (d.source && d.source !== 'tcp' ? '（合成）' : ''),
            actionText(lv.action)
            + ' · α ' + fmtNum(lv.alpha, 3) + ' / 基线 ' + fmtNum(lv.baseline, 3)
            + ' · 专注 ' + fmtNum(lv.focus, 0) + '% · 放松 ' + fmtNum(lv.relax, 0) + '%'
            + (lv.fs ? ' · ' + lv.fs + 'Hz' : '')
            + (lv.reason && !lv.accepted ? ' · ' + lv.reason : ''),
            '放松时 alpha 相对功率应升高、专注时下降；两组数值都不动就检查电极接触和参考'));
        } else {
          var rt = lv.rho || {};
          var rhoTxt = Object.keys(rt).sort(function (a, b) { return Number(a) - Number(b); })
            .map(function (k) { return k + 'Hz=' + rt[k]; }).join(' / ');
          rows.push(checkRow(lv.accepted ? 'ok' : 'warn', 'P' + p + ' 实时解码（最近3秒）',
            (lv.accepted ? '命中 ' + lv.best + 'Hz' : '未达阈值')
            + (rhoTxt ? ' · ρ ' + rhoTxt : '')
            + (lv.fs ? ' · ' + lv.fs + 'Hz' : '')
            + (lv.reason && !lv.accepted ? ' · ' + lv.reason : ''),
            '当前为 SSVEP 备用范式，需要注视对应频率的闪烁目标'));
        }
      }
    });

    if (G.mode === 'net') {
      var role = G.net.player === 2 ? '加入方 P2' : (G.net.player === 1 ? '主机 P1' : '未分配');
      var bridgeRole = d.net === 'host' ? '桥=主机' : (d.net === 'guest' ? '桥=加入方' : '桥=单人');
      if (d.net !== 'host' && d.net !== 'guest') {
        rows.push(checkRow('bad', '联机',
          '当前解码桥是单人模式，不能联机',
          '关掉当前桥窗口，改用「启动_解码桥_联机主机.bat」或「启动_解码桥_联机加入方.bat」重启；只想单人玩请回首页选「单人脑电」'));
      } else {
        rows.push(checkRow(G.net.matched ? 'ok' : 'bad', '联机',
          role + '（' + bridgeRole + (d.matched ? ' · 已匹配' : ' · 等待匹配') + '）'
          + (d.room ? ' · 房间 ' + d.room : '')
          + ' · 对手' + (d.peer ? '已连接' : '未连接'),
          G.net.matched
            ? '本机只检查 P' + localPlayerId() + ' 的脑电；对手那一路在另一台机器的检查页上看'
            : '两台机器的桥要一 host 一 guest，房间号一致；主机先启动，加入方再填主机 IP'));
      }
    }

    el.checkGrid.innerHTML = rows.join('');

    var lp = localPlayerId();
    var lps = (d.players || {})[String(lp)] || {};
    var netOk = G.mode !== 'net' || (G.net.matched && (G.net.player === 1 || G.net.player === 2));
    var ready = wsOk && !!d.version && d.paradigm === 'state' && d.source === 'tcp'
      && lps.frames > 0 && lps.age !== null && lps.age < 3
      && lps.rms > 1e-9 && lps.baseReady && netOk;
    G.checkReady = ready;
    G.checkSource = d.source || '';
    if (ready) {
      el.checkOverall.textContent = '检查通过：可以开始';
    } else if (d.source === 'synth') {
      el.checkOverall.textContent = '未通过：当前是合成脑电（自检信号），不是真实脑电';
    } else if (d.source === 'bdf') {
      el.checkOverall.textContent = '未通过：当前是 BDF 回放，不是实时脑电';
    } else if (G.mode === 'net' && !netOk) {
      el.checkOverall.textContent = '未通过：联机还没匹配好';
    } else {
      el.checkOverall.textContent = '还没准备好：看下面的红色项';
    }
    el.checkOverall.className = 'check-overall ' + (ready ? 'ok' : 'bad');
    el.checkHint.textContent = ready
      ? '如果仍然频繁出现“未识别”，看“最近解码”的原因和实时状态里的 alpha 数值。'
      : (d.source === 'synth'
        ? '合成信号只用于自检。要做真实实验，请关掉合成桥，改用“启动_解码桥_单人脑电.bat”并开始 MultiDevice 转发。'
        : '按红色项逐条排查；仍不行把这页的数值截图给开发。');
  }

  function openCheck() {
    if (!el.checkModal) return;
    el.checkModal.classList.remove('hidden');
    if (G.mode !== 'demo') {
      if (G.eeg.status !== 'open') bridgeConnect(el.wsUrl.value.trim());
      else sendBridge({ type: 'diag_request' });
    }
    runChecks();
    if (checkTimer) window.clearInterval(checkTimer);
    checkTimer = window.setInterval(function () {
      if (!el.checkModal || el.checkModal.classList.contains('hidden')) return;
      if (G.eeg.status === 'open') sendBridge({ type: 'diag_request' });
    }, 1200);
  }

  function closeCheck() {
    if (el.checkModal) el.checkModal.classList.add('hidden');
    if (checkTimer) { window.clearInterval(checkTimer); checkTimer = 0; }
  }

  function bindUI() {
    var btns = el.modeRow.querySelectorAll('.mode');
    Array.prototype.forEach.call(btns, function (b) {
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(btns, function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        G.mode = b.dataset.mode;
        syncModeUI();
      });
    });

    el.btnConnect.addEventListener('click', function () {
      G.eeg.url = el.wsUrl.value.trim();
      bridgeConnect(G.eeg.url);
    });
    el.netRoom.addEventListener('change', function () {
      if (G.mode === 'net' && G.eeg.connected) {
        sendBridge({ type: 'net_lobby', room: el.netRoom.value.trim(), name: localPlayerId() === 2 ? '共工 P2' : '祝融 P1' });
        toast('已提交房间号');
      }
    });
    el.btnStart.addEventListener('click', function () {
      if (G.mode !== 'demo' && !G.eeg.connected) { openCheck(); return; }
      startMatch();
    });
    el.btnCheck.addEventListener('click', openCheck);
    el.btnCheckClose.addEventListener('click', closeCheck);
    el.btnCheckConnect.addEventListener('click', function () {
      G.eeg.url = el.wsUrl.value.trim();
      bridgeConnect(G.eeg.url);
      window.setTimeout(runChecks, 700);
    });
    el.btnRecheck.addEventListener('click', runChecks);
    el.btnCheckGo.addEventListener('click', function () {
      if (!G.checkReady) {
        var s = G.checkSource;
        if (s === 'synth' || s === 'bdf' || s === 'sim') {
          var name = sourceName(s);
          if (!window.confirm('当前数据源是“' + name + '”，不是真实脑电。\n继续只能用于演示或链路自检，不会产生真实实验数据。\n\n仍要开始吗？')) return;
          toast(name + '：演示用途，非真实脑电');
        } else {
          toast('还没准备好：先处理检查面板里的红色项');
          return;
        }
      }
      closeCheck();
      startMatch();
    });
    el.btnAgain.addEventListener('click', startMatch);
    el.btnHome.addEventListener('click', function () { window.location.href = 'index.html'; });
  }

  function syncModeUI() {
    if (el.roomRow) el.roomRow.classList.toggle('hidden', G.mode !== 'net');
    if (el.btnCheck) el.btnCheck.classList.toggle('hidden', G.mode === 'demo');
  }

  function parseParams() {
    var q = new URLSearchParams(window.location.search);
    if (q.get('mode')) G.mode = q.get('mode');
    if (G.mode !== 'demo' && G.mode !== 'ws' && G.mode !== 'net') G.mode = 'ws';

    Array.prototype.forEach.call(el.modeRow.querySelectorAll('.mode'), function (b) {
      b.classList.toggle('on', b.dataset.mode === G.mode);
    });

    if (q.get('ws')) el.wsUrl.value = q.get('ws');
    if (q.get('room')) el.netRoom.value = q.get('room');
    G.eeg.url = el.wsUrl.value.trim();
    G.net.room = el.netRoom.value.trim();
    syncModeUI();

    if (q.get('autostart') === '1') {
      G.eeg.url = el.wsUrl.value.trim();
      window.setTimeout(startMatch, 120);
    }
  }

  function init() {
    cacheDom();
    setupCanvas();
    bindInput();
    bindUI();
    buildWorld();
    buildPips();
    bgImg.onload = function () { bgReady = true; };
    bgImg.src = 'assets/moba/bg.jpg';
    skinImg[0].onload = function () { skinReady[0] = true; };
    skinImg[0].src = HEROES[0].skin;
    skinImg[1].onload = function () { skinReady[1] = true; };
    skinImg[1].src = HEROES[1].skin;

    updateWSState();
    parseParams();
    lastFrame = performance.now();
    rafId = requestAnimationFrame(frame);
    updateHud();
  }

  /* ---------------- 对外接口 ---------------- */
  window.BCIMoba = {
    start: function (mode) { if (mode) G.mode = mode; startMatch(); },
    submit: function (player, action) { applyEEG(player || 1, action || 'attack', 1); },
    connect: function (url) { bridgeConnect(url); },
    units: function () { return G.units; },
    state: function () {
      return {
        phase: G.phase, t: G.t, kills: G.kills.slice(), energy: G.energy.slice(),
        player: { hp: G.player.hp, x: G.player.x, y: G.player.y, alive: G.player.alive },
        enemy: { hp: G.enemy.hp, x: G.enemy.x, y: G.enemy.y, alive: G.enemy.alive },
        eeg: { connected: G.eeg.connected, action: G.eeg.lastAction, round: G.eeg.round },
        stats: G.stats
      };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
