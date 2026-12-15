/* =========================================================
   脑控攻防竞技场 · 游戏主程序
   - 规则：专注=攻击 / 放松=蓄能，每 3 秒判定一次，60 秒一局
   - 未识别 → 本次不出招；攻击需要 1 点能量
   - 输入：键盘 / AI / 自动演示 / WebSocket（脑电）
   - 接口：window.BCIGame
   ========================================================= */
(function () {
  'use strict';

  var R = window.BCIRules;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var LS_KEY = 'bci-duel-settings-v2';

  var DEFAULT_CFG = {
    mode: 'keyboard',
    wsUrl: 'ws://127.0.0.1:8765',
    sound: true,
    netName: '',
    netRoom: '1'
  };

  var SKILLS = {
    1: {
      attack: { name: '焚天斩', en: 'ATTACK' },
      charge: { name: '聚焰', en: 'CHARGE' }
    },
    2: {
      attack: { name: '裂冰击', en: 'ATTACK' },
      charge: { name: '凝渊', en: 'CHARGE' }
    }
  };

  var NAMES = ['祝融', '共工'];
  var TITLES = ['赤炎之主', '玄渊之主'];
  var ACCENTS = ['255,91,44', '78,212,255'];

  var cfg = loadSettings();

  var S = {
    phase: 'idle',
    paused: false,
    phaseStart: 0,
    phaseDur: 0,
    pauseAt: 0,
    pauseDuration: 0,
    pauseReason: '',
    resumeRestart: false,
    round: 1,
    attempt: 0,
    hp: [R.RULES.START_HP, R.RULES.START_HP],
    energy: [1, 1],
    tower: [R.RULES.START_TOWER_HP, R.RULES.START_TOWER_HP],
    pending: [null, null],
    actions: [null, null],
    lastActions: [null, null],
    result: null,
    over: false,
    winner: null,
    reason: null,
    matchStart: 0,
    matchEndAt: 0,
    tickDecided: false,
    lastTick: 0,
    aiPlan: [],
    stimulusOpen: false,
    mode: cfg.mode,
    lastDataIds: [null, null],
    modalPause: false,
    log: null,
    matchId: '',
    diag: null,
    matchRemainView: null,
    /* 联机 */
    netRole: 'none',       // none | host | guest
    netStatus: 'off',      // off | waiting | matched | error | peer_lost
    netMatched: false,
    netRoom: '',
    netName: '',
    netPeer: '',
    netError: '',
    netLastStimKey: ''
  };

  var el = {};
  var flickerRAF = 0;
  var toastTimer = 0;
  var bannerTimer = 0;
  var srTimer = 0;
  var ws = null;
  var wsWanted = false;
  var wsRetryTimer = 0;
  var wsStatus = 'off'; // off | connecting | open | error
  var overlayOpen = false;
  var netNetTimer = 0;

  /* =========================================================
     初始化
     ========================================================= */
  function init() {
    cacheEls();
    buildHpPips();
    S.log = emptyLog();
    applySettingsToUI();
    bindEvents();
    initFX();
    resetMatchState();
    renderHUD();
    renderPhase();
    renderTimerIdle();
    showIntro();
    startLoop();
    parseParams();
    setNetRoleClass();
  }

  function buildHpPips() {
    [0, 1].forEach(function (i) {
      var box = el.hp[i];
      if (!box) return;
      box.innerHTML = '';
      for (var k = 0; k < R.RULES.MAX_HP; k++) {
        var pip = document.createElement('span');
        pip.className = 'pip hp-pip';
        pip.dataset.i = String(k);
        box.appendChild(pip);
      }
    });
  }

  function cacheEls() {
    el.app = $('#app');
    el.stage = $('#stage');
    el.roundValue = $('#roundValue');
    el.attemptTag = $('#attemptTag');
    el.connBadge = $('#connBadge');
    el.roleBadge = $('#roleBadge');
    el.hp = [$('#hp1'), $('#hp2')];
    el.en = [$('#en1'), $('#en2')];
    el.hpNum = [$('#hpNum1'), $('#hpNum2')];
    el.enNum = [$('#enNum1'), $('#enNum2')];
    el.ready = [$('#ready1'), $('#ready2')];
    el.panel = [$('#panel1'), $('#panel2')];
    el.status = [$('#status1'), $('#status2')];
    el.fighter = [$('#fighter1'), $('#fighter2')];
    el.fighterImg = [$('#fighterImg1'), $('#fighterImg2')];
    el.fighterHit = [$('#hit1'), $('#hit2')];
    el.tower = [$('#tower1'), $('#tower2')];
    el.towerBar = [$('#towerBar1'), $('#towerBar2')];
    el.towerNum = [$('#towerNum1'), $('#towerNum2')];
    el.towerHudBar = [$('#towerHudBar1'), $('#towerHudBar2')];
    el.towerHudNum = [$('#towerHudNum1'), $('#towerHudNum2')];
    el.calloutLayer = $('#calloutLayer');
    el.impactLayer = $('#impactLayer');
    el.damageLayer = $('#damageLayer');
    el.banner = $('#banner');
    el.bannerMain = $('#bannerMain');
    el.bannerSub = $('#bannerSub');
    el.phaseLine = $('#phaseLine');
    el.phaseDesc = $('#phaseDesc');
    el.timerText = $('#timerText');
    el.ringBar = $('#ringBar');
    el.btnStart = $('#btnStart');
    el.btnPause = $('#btnPause');
    el.btnRestart = $('#btnRestart');
    el.btnSound = $('#btnSound');
    el.btnSettings = $('#btnSettings');
    el.btnLog = $('#btnLog');
    el.hint = $('#hint');
    el.intro = $('#introOverlay');
    el.modeGrid = $('#modeGrid');
    el.btnEnter = $('#btnEnter');
    el.btnIntroSettings = $('#btnIntroSettings');
    el.result = $('#resultOverlay');
    el.resultTitle = $('#resultTitle');
    el.resultSub = $('#resultSub');
    el.resultSeal = $('#resultSeal');
    el.resultStats = $('#resultStats');
    el.pauseOverlay = $('#pauseOverlay');
    el.pauseTitle = $('#pauseTitle');
    el.pauseText = $('#pauseText');
    el.pauseKicker = $('.pause-kicker');
    el.settingsModal = $('#settingsModal');
    el.selMode = $('#selMode');
    el.inputWs = $('#inputWs');
    el.wsStatus = $('#wsStatus');
    el.btnConnect = $('#btnConnect');
    el.chkSound = $('#chkSound');
    el.btnSaveSettings = $('#btnSaveSettings');
    el.logModal = $('#logModal');
    el.logRounds = $('#logRounds');
    el.logEvents = $('#logEvents');
    el.btnExport = $('#btnExport');
    el.checkModal = $('#checkModal');
    el.checkGrid = $('#checkGrid');
    el.checkOverall = $('#checkOverall');
    el.checkHint = $('#checkHint');
    el.btnIntroCheck = $('#btnIntroCheck');
    el.btnCheckConnect = $('#btnCheckConnect');
    el.btnCheckClose = $('#btnCheckClose');
    el.guideModal = $('#guideModal');
    el.guideKicker = $('#guideKicker');
    el.guideTitle = $('#guideTitle');
    el.guideList = $('#guideList');
    el.guideRole = $('#guideRole');
    el.guideRules = $('#guideRules');
    el.skillReveal = $('#skillReveal');
    el.srCards = [$('#srCard1'), $('#srCard2')];
    el.lastSkill = [$('#lastSkill1'), $('#lastSkill2')];
    el.btnGuideConfirm = $('#btnGuideConfirm');
    el.btnGuideBack = $('#btnGuideBack');
    el.toast = $('#toast');
    el.flash = $('#flash');
    el.cards = $$('.skill-card');
    el.netOverlay = $('#netOverlay');
    el.netName = $('#netName');
    el.netRoom = $('#netRoom');
    el.netJoin = $('#netJoin');
    el.netCancel = $('#netCancel');
    el.netStatusLine = $('#netStatusLine');
  }

  function initFX() {
    window.FX.init($('#fx'));
  }

  function loadSettings() {
    var out = Object.assign({}, DEFAULT_CFG);
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var obj = JSON.parse(raw);
        Object.keys(DEFAULT_CFG).forEach(function (k) {
          if (obj[k] !== undefined) out[k] = obj[k];
        });
      }
    } catch (e) { /* ignore */ }
    if (['keyboard', 'ai', 'demo', 'ws', 'net'].indexOf(out.mode) === -1) out.mode = 'keyboard';
    return out;
  }

  function saveSettings() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
  }

  function parseParams() {
    var p = new URLSearchParams(window.location.search);
    if (p.get('mode')) cfg.mode = p.get('mode');
    if (p.get('ws')) cfg.wsUrl = p.get('ws');
    if (p.get('room')) cfg.netRoom = p.get('room');
    if (p.get('name')) cfg.netName = p.get('name');
    S.mode = cfg.mode;
    applySettingsToUI();
    if (cfg.mode === 'net' && p.get('lobby') === '1') {
      setTimeout(function () { openNetLobby(); }, 300);
      return;
    }
    if (p.get('autostart') === '1') {
      setTimeout(function () { startMatch(); }, 500);
    }
  }

  /* =========================================================
     设置 & UI 初始状态
     ========================================================= */
  function applySettingsToUI() {
    Sfx.setEnabled(cfg.sound);
    el.btnSound.innerHTML = '<svg class="ic"><use href="#' + (cfg.sound ? 'i-sound' : 'i-mute') + '"></use></svg>';
    el.selMode.value = cfg.mode;
    el.inputWs.value = cfg.wsUrl;
    el.chkSound.checked = cfg.sound;
    $('#docWs').textContent = cfg.wsUrl;
    $$('.mode-card').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === cfg.mode);
    });
    updateWSBadge();
    updateHint();
  }

  /* =========================================================
     对局状态
     ========================================================= */
  function emptyLog() {
    return {
      meta: {
        app: 'BCI Duel Arena',
        version: '1.0.0',
        startedAt: null,
        endedAt: null,
        mode: cfg.mode,
        config: {
          maxHP: R.RULES.MAX_HP,
          maxTowerHP: R.RULES.MAX_TOWER_HP,
          startEnergy: R.RULES.START_ENERGY,
          tickMs: R.RULES.TICK_MS,
          matchMs: R.RULES.MATCH_MS,
          actions: ['attack', 'charge', 'none']
        },
        device: { wsUrl: cfg.wsUrl }
      },
      rounds: [],
      events: []
    };
  }

  function resetMatchState() {
    S.phase = 'idle';
    S.paused = false;
    S.phaseStart = 0;
    S.phaseDur = 0;
    S.pauseAt = 0;
    S.pauseDuration = 0;
    S.resumeRestart = false;
    S.round = 1;
    S.attempt = 0;
    S.hp = [R.RULES.START_HP, R.RULES.START_HP];
    S.energy = [R.RULES.START_ENERGY, R.RULES.START_ENERGY];
    S.tower = [R.RULES.START_TOWER_HP, R.RULES.START_TOWER_HP];
    S.pending = [null, null];
    S.actions = [null, null];
    S.lastActions = [null, null];
    S.result = null;
    S.over = false;
    S.winner = null;
    S.reason = null;
    S.matchStart = 0;
    S.matchEndAt = 0;
    S.matchRemainView = null;
    S.tickDecided = false;
    S.lastTick = 0;
    S.aiPlan = [];
    S.stimulusOpen = false;
    S.lastDataIds = [null, null];
    S.matchId = '';
    S.diag = null;
    el.app.dataset.phase = 'idle';
    clearCallouts();
    hideSkillReveal();
    clearDamage();
    resetFighter();
    resetTowers();
    resetCards();
    el.banner.classList.remove('show');
  }

  function resetFighter() {
    el.fighter.forEach(function (f, i) {
      f.classList.remove('winner', 'defeated', 'cast-attack', 'cast-charge');
      el.fighterHit[i].classList.remove('on');
      var img = el.fighterImg[i];
      img.style.filter = '';
      try {
        img.getAnimations().forEach(function (a) {
          if (a.animationName !== 'breathe') a.cancel();
        });
      } catch (e) { /* ignore */ }
    });
  }

  function resetTowers() {
    el.tower.forEach(function (node) {
      if (!node) return;
      node.classList.remove('destroyed', 'hit');
    });
  }

  function resetCards() {
    el.cards.forEach(function (c) {
      c.classList.remove('armed', 'locked', 'revealed', 'dimmed', 'flicker-on');
    });
  }

  function startMatch() {
    if (cfg.mode === 'net') {
      if (!S.netMatched || S.netRole !== 'host') {
        openNetLobby();
        return;
      }
    }
    Sfx.unlock();
    hideOverlays();
    if (el.settingsModal) el.settingsModal.classList.add('hidden');
    if (el.logModal) el.logModal.classList.add('hidden');
    S.paused = false;
    S.modalPause = false;
    el.result.classList.add('hidden');
    el.pauseOverlay.classList.add('hidden');
    el.intro.classList.add('hidden');
    el.app.classList.add('in-match');
    overlayOpen = false;

    resetMatchState();
    S.mode = cfg.mode;
    S.netLastStimKey = '';
    setNetRoleClass();
    announceMode();
    S.matchStart = Date.now();
    S.matchId = 'duel-' + S.matchStart.toString(36);
    S.log = emptyLog();
    S.log.meta.startedAt = new Date().toISOString();
    S.log.meta.mode = S.mode;
    S.log.meta.device.wsUrl = cfg.wsUrl;

    if (S.mode === 'ws') {
      wsWanted = true;
      connectWS(cfg.wsUrl);
    } else if (S.mode === 'net') {
      wsWanted = true;
      if (!ws || ws.readyState > 1) connectWS(cfg.wsUrl);
    }

    logEvent('match_start', { mode: S.mode, matchId: S.matchId, room: S.netRoom, role: S.netRole });
    emit('match_start', { mode: S.mode, matchId: S.matchId });

    el.btnStart.disabled = true;
    el.btnPause.disabled = (S.mode === 'net' && S.netRole === 'guest');
    el.btnRestart.disabled = (S.mode === 'net' && S.netRole === 'guest');
    el.btnPause.textContent = (S.mode === 'net' && S.netRole === 'guest') ? '暂停（主机）' : '暂停';

    if (S.mode === 'net' && S.netRole === 'host') startNetHeartbeat();
    beginMatch();
    FX.setAmbient(true);
  }

  function beginMatch() {
    S.pending = [null, null];
    S.actions = [null, null];
    S.result = null;
    S.aiPlan = [];
    S.lastTick = 0;
    S.tickDecided = false;
    S.attempt = 0;

    clearCallouts();
    clearDamage();
    resetCards();
    resetFighter();
    updateWSBadge();
    renderHUD();
    renderTimerIdle();

    S.matchEndAt = performance.now() + 2600 + R.RULES.MATCH_MS;
    S.matchRemainView = null;
    enterPhase('prepare', 2600);
    showBanner('准备开始', identityBannerSub(), 2.4);
    logEvent('match_prepare', {});
  }

  function startTick() {
    if (S.over) return;
    var now = performance.now();
    var left = (S.matchRemainView !== null && S.mode === 'net' && S.netRole === 'guest')
      ? S.matchRemainView
      : (S.matchEndAt - now);
    if (left <= 200) {
      endMatch('time');
      return;
    }

    S.attempt += 1;
    S.pending = [null, null];
    S.actions = [null, null];
    S.result = null;
    S.aiPlan = [];
    S.lastTick = 0;
    S.tickDecided = false;

    clearCallouts();
    resetCards();
    renderLastSkill();
    el.fighter.forEach(function (f) { f.classList.remove('winner', 'defeated'); });
    el.cards.forEach(function (c) { c.classList.add('armed'); });

    var dur = Math.min(R.RULES.TICK_MS, left);
    enterPhase('stimulus', dur);
    S.phaseStart = performance.now();
    S.stimulusOpen = true;

    var t0 = Date.now();
    var freqs = freqMap();
    var payload = {
      type: 'stimulus_on',
      round: S.round,
      attempt: S.attempt,
      windowMs: dur,
      t0: t0,
      freqs: freqs,
      players: [1, 2]
    };
    sendWS(payload);
    logEvent('stimulus_on', {
      round: S.round, attempt: S.attempt, windowMs: dur, t0: t0
    });
    emit('stimulus_on', payload);
    Sfx.play('stim');
    planAI();
    renderPhase();
  }

  function stopStimulus() {
    if (!S.stimulusOpen) return;
    S.stimulusOpen = false;
    var t1 = Date.now();
    sendWS({ type: 'stimulus_off', round: S.round, attempt: S.attempt, t1: t1 });
    logEvent('stimulus_off', { round: S.round, attempt: S.attempt, t1: t1 });
    emit('stimulus_off', { round: S.round, attempt: S.attempt, t1: t1 });
  }

  function submitSelection(player, action, meta) {
    meta = meta || {};
    if (S.phase !== 'stimulus' || S.paused || S.tickDecided) return false;
    if (player !== 1 && player !== 2) return false;
    if (action !== 'attack' && action !== 'charge') return false;
    if (S.pending[player - 1]) return false;
    if (meta.dataId && S.lastDataIds[player - 1] === meta.dataId) return false;

    S.pending[player - 1] = {
      action: action,
      source: meta.source || 'api',
      confidence: (meta.confidence === undefined ? null : meta.confidence),
      dataId: meta.dataId || null,
      at: Date.now()
    };
    if (meta.dataId) S.lastDataIds[player - 1] = meta.dataId;

    logEvent('selection', {
      player: player, action: action, source: meta.source || 'api',
      confidence: meta.confidence === undefined ? null : meta.confidence,
      dataId: meta.dataId || null, round: S.round, attempt: S.attempt
    });
    emit('selection', { player: player, action: action, round: S.round, attempt: S.attempt });
    Sfx.play('lock');
    renderReadyChips();
    renderPanelStatus();
    netBroadcast();
    return true;
  }

  function submitNoAction(player, meta) {
    meta = meta || {};
    if (S.phase !== 'stimulus' || S.paused || S.tickDecided) return false;
    if (player !== 1 && player !== 2) return false;
    if (S.pending[player - 1]) return false;
    S.pending[player - 1] = {
      action: 'none',
      source: meta.source || 'eeg',
      confidence: (meta.confidence === undefined ? null : meta.confidence),
      dataId: meta.dataId || null,
      at: Date.now()
    };
    renderReadyChips();
    renderPanelStatus();
    netBroadcast();
    return true;
  }

  function blockedAttack(player, action) {
    if (action === 'attack' && (S.energy[player - 1] || 0) < 1) {
      toast('能量不足 · 先放松蓄能', 'err');
      return true;
    }
    return false;
  }

  function decideTick() {
    if (S.tickDecided) return;
    S.tickDecided = true;
    [0, 1].forEach(function (i) {
      if (!S.pending[i]) {
        S.pending[i] = { action: 'none', source: 'none', confidence: null, dataId: null, at: Date.now() };
      }
    });
    S.actions = [
      S.pending[0] ? S.pending[0].action : 'none',
      S.pending[1] ? S.pending[1].action : 'none'
    ];

    if (S.stimulusOpen) stopStimulus();

    var st = { hp: S.hp.slice(), energy: S.energy.slice(), tower: S.tower.slice() };
    var res = R.resolve(st, S.actions);
    S.result = res;
    S.lastActions = S.actions.slice();
    S.hp = res.hp.slice();
    S.energy = res.energy.slice();
    S.tower = res.tower.slice();
    S.over = res.over;
    S.winner = res.winner;
    S.reason = res.reason;

    recordTick();
    renderHUD(true);
    markCards();
    playTickEffects();

    var msg = roundBannerText(res, S.actions);
    showBanner(msg.main, msg.sub, 1.5);

    var payload = {
      type: 'round_result',
      round: S.round,
      attempt: S.attempt,
      actions: { p1: S.actions[0], p2: S.actions[1] },
      attackValid: res.attackValid.slice(),
      damage: res.damage.slice(),
      towerDamage: res.towerDamage.slice(),
      hp: S.hp.slice(),
      energy: S.energy.slice(),
      tower: S.tower.slice(),
      over: S.over,
      winner: S.winner,
      reason: S.reason
    };
    sendWS(payload);
    emit('round_result', payload);
    logEvent('tick_result', {
      tick: S.attempt, actions: payload.actions,
      attackValid: res.attackValid, damage: res.damage,
      towerDamage: res.towerDamage,
      hp: S.hp.slice(), energy: S.energy.slice(), tower: S.tower.slice()
    });
    netBroadcast();

    if (S.over) {
      var koReason = res.reason;
      window.setTimeout(function () {
        if (S.over && S.phase !== 'over') endMatch(koReason);
      }, 900);
    }
  }

  function markCards() {
    el.cards.forEach(function (c) {
      c.classList.remove('armed');
      var p = Number(c.dataset.player);
      if (c.dataset.action === S.actions[p - 1]) c.classList.add('revealed');
      else c.classList.add('dimmed');
    });
  }

  function playTickEffects() {
    if (!S.result) return;
    var res = S.result;

    [1, 2].forEach(function (p) {
      var a = S.actions[p - 1];
      if (!a || a === 'none') return;
      var skill = SKILLS[p][a];
      if (!skill) return;
      var selfPoint = fighterPoint(p, 0.46);
      var accent = ACCENTS[p - 1];
      floatText(selfPoint.x, selfPoint.y - 78, skill.name, 'skill');

      if (a === 'attack') {
        if (!res.attackValid[p - 1]) {
          floatText(selfPoint.x, selfPoint.y - 30, '能量不足', 'buff');
          Sfx.play('fizzle');
          return;
        }
        var foe = 3 - p;
        var hadTower = res.preTower[foe - 1] > 0;
        var target = hadTower ? towerPoint(foe) : fighterPoint(foe, 0.47);
        FX.trail(selfPoint.x, selfPoint.y + 30, target.x, target.y, accent, 16);
        runAttack(p, target);
        Sfx.play('slash');
        window.setTimeout(function () {
          if (hadTower) {
            hitTower(foe);
            FX.impact(target.x, target.y, accent, 'big');
            FX.burst(target.x, target.y, p === 1 ? '255,190,120' : '190,235,255', 30, p === 1 ? 'spark' : 'ice');
            floatText(target.x, target.y - 34, '-1', 'tower');
            if (res.tower[foe - 1] <= 0) destroyTower(foe);
          } else {
            FX.slash(target.x, target.y, p === 1 ? 1 : -1, accent);
            FX.impact(target.x, target.y, accent, 'big');
            FX.burst(target.x, target.y, p === 1 ? '255,190,120' : '190,235,255', 26, p === 1 ? 'spark' : 'ice');
            hitFighter(foe);
            floatText(target.x, target.y - 22, '-1', foe === 2 ? 'ice' : '');
          }
          flash(p === 1 ? 'rgba(255,210,160,.45)' : 'rgba(190,235,255,.45)');
          shake('lg');
          Sfx.play('hit');
        }, 430);
      } else if (a === 'charge') {
        el.fighter[p - 1].classList.add('cast-charge');
        el.fighterImg[p - 1].animate([
          { transform: 'translateY(0) scale(1)' },
          { transform: 'translateY(-12px) scale(1.045)', offset: 0.42 },
          { transform: 'translateY(0) scale(1)' }
        ], { duration: 950, easing: 'cubic-bezier(.25,.8,.3,1)' });
        window.setTimeout(function () {
          el.fighter[p - 1].classList.remove('cast-charge');
        }, 1100);
        FX.charge(selfPoint.x, selfPoint.y + 30, accent);
        FX.ring(selfPoint.x, selfPoint.y + 16, accent, 12, 210, 0.8, 3);
        FX.ring(selfPoint.x, selfPoint.y + 10, accent, 40, 150, 0.55, 1.6);
        Sfx.play('charge');
        floatText(selfPoint.x, selfPoint.y - 46, '能量 +1', 'buff');
      }
    });
  }

  function recordTick() {
    var res = S.result;
    if (!res) return;
    S.log.rounds.push({
      tick: S.attempt,
      p1: {
        action: S.actions[0],
        skill: SKILLS[1][S.actions[0]] ? SKILLS[1][S.actions[0]].name : null,
        source: S.pending[0] ? S.pending[0].source : null,
        confidence: S.pending[0] ? S.pending[0].confidence : null,
        dataId: S.pending[0] ? S.pending[0].dataId : null,
        attackValid: res.attackValid[0],
        damageTaken: res.damage[0],
        hpBefore: res.preHP[0], hpAfter: res.hp[0],
        energyBefore: res.preEnergy[0], energyAfter: res.energy[0],
        towerBefore: res.preTower[0], towerAfter: res.tower[0],
        towerDamage: res.towerDamage[0]
      },
      p2: {
        action: S.actions[1],
        skill: SKILLS[2][S.actions[1]] ? SKILLS[2][S.actions[1]].name : null,
        source: S.pending[1] ? S.pending[1].source : null,
        confidence: S.pending[1] ? S.pending[1].confidence : null,
        dataId: S.pending[1] ? S.pending[1].dataId : null,
        attackValid: res.attackValid[1],
        damageTaken: res.damage[1],
        hpBefore: res.preHP[1], hpAfter: res.hp[1],
        energyBefore: res.preEnergy[1], energyAfter: res.energy[1],
        towerBefore: res.preTower[1], towerAfter: res.tower[1],
        towerDamage: res.towerDamage[1]
      },
      over: res.over,
      winner: res.winner,
      reason: res.reason,
      at: new Date().toISOString()
    });
  }

  /* =========================================================
     结束 / 暂停
     ========================================================= */
  function endMatch(reason) {
    if (S.phase === 'over') return;
    stopStimulus();
    stopNetHeartbeat();
    S.over = true;

    if (reason === 'time') {
      S.reason = 'time';
      if (S.hp[0] > S.hp[1]) S.winner = 1;
      else if (S.hp[1] > S.hp[0]) S.winner = 2;
      else if (S.tower[0] > S.tower[1]) S.winner = 1;
      else if (S.tower[1] > S.tower[0]) S.winner = 2;
      else S.winner = 0;
    } else if (reason) {
      S.reason = reason;
    }

    enterPhase('over', 0);
    el.btnStart.disabled = false;
    el.btnPause.disabled = true;
    el.btnRestart.disabled = false;
    el.cards.forEach(function (c) {
      c.classList.remove('armed', 'revealed', 'dimmed', 'flicker-on');
      c.classList.add('locked');
    });
    renderHUD(false);

    el.fighter.forEach(function (f, i) {
      if (S.winner === 0) return;
      if (S.winner === i + 1) f.classList.add('winner');
      else f.classList.add('defeated');
    });

    if (S.winner === 0) {
      FX.victory('232,195,122');
    } else {
      FX.victory(ACCENTS[S.winner - 1]);
    }
    Sfx.play(S.winner === 0 ? 'reveal' : 'win');

    S.log.meta.endedAt = new Date().toISOString();
    logEvent('match_end', {
      winner: S.winner, reason: S.reason,
      hp: S.hp.slice(), energy: S.energy.slice(), ticks: S.attempt
    });
    var payload = {
      type: 'match_end', matchId: S.matchId,
      winner: S.winner, reason: S.reason,
      hp: S.hp.slice(), energy: S.energy.slice(),
      ticks: S.attempt
    };
    sendWS(payload);
    emit('match_end', payload);
    var shownFor = S.matchId;
    window.setTimeout(function () {
      if (S.matchId === shownFor && S.over) {
        showResult();
        exportReport(true);
      }
    }, 500);
  }

  function showResult() {
    var w = S.winner;
    var draw = w === 0;
    var reasonText = S.reason === 'double-ko'
      ? '同归于尽 · 双双倒下'
      : S.reason === 'ko'
        ? '击破对手 · 血量归零'
        : '60 秒战罢 · 按剩余血量与防御塔判定';

    el.resultSeal.textContent = draw ? '和' : '胜';
    el.resultTitle.textContent = draw ? '平 局' : '胜 利';
    el.resultSub.textContent = draw
      ? '势均力敌 · ' + reasonText
      : NAMES[w - 1] + ' · ' + TITLES[w - 1] + ' · ' + reasonText;

    var sec = Math.max(0, Math.round((Date.now() - S.matchStart) / 1000));
    var mm = Math.floor(sec / 60);
    var ss = sec % 60;
    el.resultStats.innerHTML =
      stat(S.attempt + ' 次', '状态判定') +
      stat(mm + ':' + (ss < 10 ? '0' : '') + ss, '对局用时') +
      stat(S.hp[0] + ' HP / ' + S.tower[0] + ' 塔', NAMES[0]) +
      stat(S.hp[1] + ' HP / ' + S.tower[1] + ' 塔', NAMES[1]);

    el.result.classList.remove('hidden');
    overlayOpen = true;
    logEvent('result_shown', { winner: w });
  }

  function stat(v, k) {
    return '<div class="stat"><b>' + v + '</b><span>' + k + '</span></div>';
  }

  function pauseGame(reason) {
    if (S.paused || S.phase === 'idle' || S.phase === 'over') return;
    S.paused = true;
    S.pauseAt = performance.now();
    S.pauseReason = reason || 'manual';
    S.resumeRestart = false;

    if (S.phase === 'stimulus') {
      stopStimulus();
      S.resumeRestart = true;
    }

    if (reason === 'peer') {
      el.pauseKicker.textContent = 'CONNECTION LOST';
      el.pauseTitle.textContent = '对 手 断 开';
      el.pauseText.textContent = '与对手的连接已断开，正在等待对手重新加入。继续后本次判定会重新开始。';
    } else {
      el.pauseKicker.textContent = 'PAUSED';
      el.pauseTitle.textContent = '战 斗 暂 停';
      el.pauseText.textContent = S.resumeRestart
        ? '本次判定窗口已中止。继续后将重新开始本次判定，血量与能量不变。'
        : '对局时钟已冻结，继续后接着进行。';
    }
    el.pauseOverlay.classList.remove('hidden');
    document.querySelector('.pause-panel').classList.remove('net-lock');
    el.btnPause.textContent = '继续';
    Sfx.play('pause');
    logEvent('pause', { reason: S.pauseReason, phase: S.phase });
    netBroadcast();
  }

  function resumeGame() {
    if (!S.paused) return;
    S.paused = false;
    el.pauseOverlay.classList.add('hidden');
    el.btnPause.textContent = '暂停';

    var delta = performance.now() - S.pauseAt;
    if (S.matchEndAt) S.matchEndAt += delta;

    if (S.resumeRestart) {
      S.resumeRestart = false;
      startTick();
      logEvent('resume', { restartTick: true, attempt: S.attempt });
      netBroadcast();
      return;
    }

    S.phaseStart += delta;
    logEvent('resume', { phase: S.phase });
    if (S.phase === 'stimulus') renderPhase();
    Sfx.play('click');
    netBroadcast();
  }

  function togglePause() {
    if (S.paused) resumeGame();
    else pauseGame('manual');
  }

  function returnHome() {
    stopNetHeartbeat();
    if (S.paused) {
      S.paused = false;
      el.pauseOverlay.classList.add('hidden');
    }
    resetMatchState();
    if (S.mode === 'net') {
      S.netMatched = false;
      S.netStatus = 'off';
      S.netRole = 'none';
      S.netPeer = '';
      setNetRoleClass();
      if (el.netOverlay) el.netOverlay.classList.add('hidden');
      if (el.netName) { el.netName.disabled = false; el.netRoom.disabled = false; }
    }
    renderHUD();
    renderPhase();
    renderTimerIdle();
    el.btnStart.disabled = false;
    el.btnPause.disabled = true;
    el.btnPause.textContent = '暂停';
    el.btnRestart.disabled = true;
    el.app.classList.remove('in-match');
    S.modalPause = false;
    el.result.classList.add('hidden');
    el.pauseOverlay.classList.add('hidden');
    showIntro();
    overlayOpen = false;
    FX.setAmbient(true);
  }

  /* =========================================================
     相位 / 渲染
     ========================================================= */
  function enterPhase(phase, dur) {
    S.phase = phase;
    S.phaseStart = performance.now();
    S.phaseDur = dur || 0;
    el.app.dataset.phase = phase;
    renderPhase();
    renderLastSkill();
    renderTimerIdle();
    emit('phase', { phase: phase, round: S.round, attempt: S.attempt });
    netBroadcast();
  }

  function matchRemainMs() {
    if (S.mode === 'net' && S.netRole === 'guest' && S.matchRemainView !== null) {
      var since = performance.now() - (S.matchViewAt || performance.now());
      return Math.max(0, S.matchRemainView - since);
    }
    if (!S.matchEndAt) return R.RULES.MATCH_MS;
    return Math.max(0, S.matchEndAt - performance.now());
  }

  function updateMatchClock() {
    if (!el.roundValue) return;
    var remain = (S.phase === 'idle' || S.phase === 'prepare')
      ? R.RULES.MATCH_MS
      : matchRemainMs();
    el.roundValue.textContent = String(Math.ceil(remain / 1000));
  }

  function renderPhase() {
    var phase = S.phase;
    var text = '';
    var desc = '';

    if (phase === 'idle') {
      text = '等待开始';
      desc = '选择输入方式后开始对战';
    } else if (phase === 'prepare') {
      text = '准备开始';
      desc = '放松下来 · 每 3 秒判定一次，共 60 秒';
    } else if (phase === 'stimulus') {
      text = '第 ' + S.attempt + ' 次判定';
      desc = '专注 → 攻击 · 放松 → 蓄能 · 先推塔再打英雄';
    } else if (phase === 'over') {
      text = '对局结束';
      desc = '查看最终结果';
    }
    el.phaseLine.textContent = text;
    el.phaseDesc.textContent = desc;

    el.cards.forEach(function (c) {
      c.classList.toggle('armed', phase === 'stimulus' && !S.paused && !S.tickDecided);
    });
    updateMatchClock();
    renderReadyChips();
    renderPanelStatus();
    renderAttemptTag();
  }

  function renderAttemptTag() {
    if (S.phase === 'stimulus' && S.attempt > 0) {
      el.attemptTag.textContent = '第 ' + S.attempt + ' 次判定';
      el.attemptTag.classList.add('show');
    } else if (S.phase === 'over' && S.attempt > 0) {
      el.attemptTag.textContent = '共 ' + S.attempt + ' 次判定';
      el.attemptTag.classList.add('show');
    } else {
      el.attemptTag.classList.remove('show');
    }
  }

  function renderHUD(animate) {
    renderLastSkill();
    updateMatchClock();
    [0, 1].forEach(function (i) {
      var hpVal = S.hp[i];
      var enVal = S.energy[i];
      el.hpNum[i].textContent = String(hpVal);
      el.enNum[i].textContent = String(enVal);

      var hpPips = $$('.hp-pip', el.hp[i]);
      hpPips.forEach(function (pip, idx) {
        var on = idx < hpVal;
        if (animate && !on && pip.classList.contains('on')) {
          pip.classList.add('breaking');
          (function (node) {
            window.setTimeout(function () { node.classList.remove('breaking'); }, 650);
          }(pip));
        }
        pip.classList.toggle('on', on);
      });

      var enPips = $$('.en-pip', el.en[i]);
      enPips.forEach(function (pip, idx) {
        pip.classList.toggle('on', idx < enVal);
      });

      var towerVal = S.tower[i];
      var towerPct = Math.max(0, Math.min(100, towerVal / R.RULES.MAX_TOWER_HP * 100));
      if (el.towerBar[i]) el.towerBar[i].style.width = towerPct + '%';
      if (el.towerHudBar[i]) el.towerHudBar[i].style.width = towerPct + '%';
      if (el.towerNum[i]) el.towerNum[i].textContent = String(towerVal);
      if (el.towerHudNum[i]) el.towerHudNum[i].textContent = String(towerVal);
      if (el.tower[i]) el.tower[i].classList.toggle('destroyed', towerVal <= 0);
    });
    renderAttemptTag();
    renderReadyChips();
  }

  function renderReadyChips() {
    [0, 1].forEach(function (i) {
      var node = el.ready[i];
      var txt = '待命';
      var cls = '';
      var pending = S.pending[i];

      if (S.phase === 'idle') {
        txt = '待命';
      } else if (S.phase === 'prepare') {
        txt = '准备';
        cls = 'live';
      } else if (S.phase === 'stimulus') {
        if (pending) {
          txt = pending.action === 'none' ? '未识别' : (pending.action === 'attack' ? '攻击' : '蓄能');
          cls = pending.action === 'none' ? 'warn' : 'on';
        } else if (controller(i + 1) === 'peer') { txt = '对手'; cls = 'live'; }
        else if (controller(i + 1) === 'ai') { txt = '电脑'; cls = 'live'; }
        else if (controller(i + 1) === 'eeg') { txt = '识别中'; cls = 'live'; }
        else { txt = '待出招'; cls = 'live'; }
      } else if (S.phase === 'over') {
        txt = '终局';
      }
      node.textContent = txt;
      node.className = 'ready-chip ' + cls;
    });
  }

  function renderPanelStatus() {
    [0, 1].forEach(function (i) {
      var node = el.status[i];
      var txt = '等待开始';
      if (S.phase === 'prepare') txt = '准备';
      else if (S.phase === 'stimulus') {
        if (S.pending[i]) {
          txt = S.pending[i].action === 'none' ? '本次未识别 · 不出招' : '已识别 · 等待结算';
        } else if (controller(i + 1) === 'peer') txt = '对手操作中…';
        else if (controller(i + 1) === 'ai') txt = '电脑思考中…';
        else if (controller(i + 1) === 'eeg') txt = '等待脑电结果…';
        else txt = '专注或放松';
      } else if (S.phase === 'over') txt = '对局结束';
      node.textContent = txt;
      el.panel[i].classList.toggle('live', S.phase === 'stimulus' && !S.paused);
    });
  }

  function updateTimerDisplay(remain) {
    if (S.phaseDur <= 0) {
      el.timerText.textContent = '--';
      el.ringBar.style.strokeDashoffset = '0';
      return;
    }
    if (S.phase === 'prepare' || S.phase === 'stimulus') {
      el.timerText.textContent = S.phase === 'stimulus'
        ? (Math.max(0, remain) / 1000).toFixed(1)
        : String(Math.max(0, Math.ceil(remain / 1000)));
    } else {
      el.timerText.textContent = '—';
    }
    var ratio = Math.max(0, Math.min(1, remain / S.phaseDur));
    el.ringBar.style.strokeDashoffset = String(188.5 * (1 - ratio));
  }

  function renderTimerIdle() {
    el.timerText.textContent = '--';
    el.ringBar.style.strokeDashoffset = '0';
  }

  function resultShort() {
    if (!S.result) return '';
    var d = S.result.damage;
    if (d[0] === 0 && d[1] === 0) return '本次判定无伤害';
    if (d[0] > 0 && d[1] > 0) return '双方命中 · 各 -1 HP';
    if (d[1] > 0) return NAMES[0] + ' 命中 · ' + NAMES[1] + ' -1 HP';
    return NAMES[1] + ' 命中 · ' + NAMES[0] + ' -1 HP';
  }

  /* =========================================================
     出招视觉
     ========================================================= */
  function showCallouts() {
    clearCallouts();
    [1, 2].forEach(function (p) {
      var action = S.actions[p - 1];
      if (!action || action === 'none') return;
      var valid = action === 'attack' ? S.result.attackValid[p - 1] : true;
      var skill = SKILLS[p][action];
      if (!skill) return;
      var icon = action === 'attack' ? 'i-sword' : 'i-bolt';
      var div = document.createElement('div');
      div.className = 'callout p' + p + ' show';
      div.innerHTML =
        '<svg class="co-icon"><use href="#' + icon + '"></use></svg>' +
        '<div><b>' + skill.name + '</b><em>' + skill.en + '</em>' +
        (valid ? '' : '<span class="co-flag">能量不足 · 攻击失效</span>') +
        '</div>';
      el.calloutLayer.appendChild(div);
    });
  }

  function clearCallouts() {
    el.calloutLayer.innerHTML = '';
  }

  function showSkillReveal() {
    if (!el.skillReveal || !el.srCards[0]) return;
    [1, 2].forEach(function (p) {
      var card = el.srCards[p - 1];
      var a = S.actions[p - 1];
      var skill = SKILLS[p][a];
      var icon = a === 'attack' ? 'i-sword' : a === 'charge' ? 'i-bolt' : 'i-close';
      var act = a === 'attack' ? '攻击 · 专注' : a === 'charge' ? '蓄能 · 放松' : '未识别';
      var invalid = a === 'attack' && S.result && !S.result.attackValid[p - 1];
      card.querySelector('.sr-name').textContent = skill ? skill.name : '未出招';
      card.querySelector('.sr-act').textContent = act + (invalid ? ' · 能量不足' : '');
      card.querySelector('.sr-icon use').setAttribute('href', '#' + icon);
      card.classList.toggle('none', !skill);
      card.classList.toggle('invalid', !!invalid);
    });
    el.skillReveal.classList.add('show');
    window.clearTimeout(srTimer);
    srTimer = window.setTimeout(function () {
      el.skillReveal.classList.remove('show');
    }, 1300);
  }

  function hideSkillReveal() {
    if (el.skillReveal) el.skillReveal.classList.remove('show');
  }

  function renderLastSkill() {
    var live = S.phase === 'stimulus';
    [1, 2].forEach(function (p) {
      var node = el.lastSkill[p - 1];
      if (!node) return;
      var a = live ? S.actions[p - 1] : S.lastActions[p - 1];
      var skill = SKILLS[p][a];
      node.querySelector('span').textContent = live ? '本次' : '上次';
      node.querySelector('b').textContent = skill ? skill.name : (a === 'none' ? '未出招' : '—');
      node.classList.toggle('none', !skill);
    });
  }

  function clearDamage() {
    el.damageLayer.innerHTML = '';
  }

  function fighterPoint(player, fy) {
    var node = el.fighter[player - 1];
    var r = node.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height * (fy === undefined ? 0.45 : fy) };
  }

  function towerPoint(player) {
    var node = el.tower[player - 1];
    if (!node) return fighterPoint(player, 0.47);
    var r = node.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height * 0.34 };
  }

  function runAttack(player, target) {
    var img = el.fighterImg[player - 1];
    var node = el.fighter[player - 1];
    var r = img.getBoundingClientRect();
    var sx = r.left + r.width / 2;
    var sy = r.top + r.height * 0.82;
    var approachX = target.x + (player === 1 ? -58 : 58);
    var approachY = target.y + 34;
    var dx = approachX - sx;
    var dy = approachY - sy;
    var dir = player === 1 ? 1 : -1;
    node.classList.add('cast-attack');
    window.setTimeout(function () { node.classList.remove('cast-attack'); }, 1100);
    img.animate([
      { transform: 'translate(0, 0) scale(1) rotate(0deg)' },
      { transform: 'translate(' + (dx * 0.08) + 'px,' + (dy * 0.08) + 'px) scale(1.02) rotate(' + (2 * dir) + 'deg)', offset: 0.12 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.92) rotate(' + (7 * dir) + 'deg)', offset: 0.42 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.92) rotate(' + (7 * dir) + 'deg)', offset: 0.58 },
      { transform: 'translate(' + (dx * 0.55) + 'px,' + (dy * 0.55) + 'px) scale(1.02) rotate(' + (2 * dir) + 'deg)', offset: 0.78 },
      { transform: 'translate(0, 0) scale(1) rotate(0deg)' }
    ], { duration: 1000, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }

  function hitTower(player) {
    var node = el.tower[player - 1];
    if (!node) return;
    node.classList.remove('hit');
    void node.offsetWidth;
    node.classList.add('hit');
    window.setTimeout(function () { node.classList.remove('hit'); }, 520);
  }

  function destroyTower(player) {
    var node = el.tower[player - 1];
    if (!node) return;
    node.classList.add('destroyed');
    var pt = towerPoint(player);
    var accent = player === 2 ? '78,212,255' : '255,91,44';
    var type = player === 2 ? 'ice' : 'spark';
    FX.impact(pt.x, pt.y, accent, 'big');
    FX.burst(pt.x, pt.y, accent, 54, type);
    FX.ring(pt.x, pt.y, accent, 26, 280, 1.1, 4);
    flash(player === 2 ? 'rgba(190,235,255,.35)' : 'rgba(255,210,160,.35)');
    shake('lg');
    showBanner('防 御 塔 倒 下', (player === 1 ? 'P1' : 'P2') + ' 外塔被摧毁，英雄暴露', 1.6);
    Sfx.play('hit');
  }

  function hitFighter(player) {
    var node = el.fighterHit[player - 1];
    node.classList.remove('on');
    void node.offsetWidth;
    node.classList.add('on');
    window.setTimeout(function () { node.classList.remove('on'); }, 560);
  }

  function floatText(x, y, text, cls) {
    var div = document.createElement('div');
    div.className = 'dmg ' + (cls || '');
    div.textContent = text;
    div.style.left = x + 'px';
    div.style.top = y + 'px';
    el.damageLayer.appendChild(div);
    window.setTimeout(function () { div.remove(); }, 1250);
  }

  function flash(color) {
    el.flash.style.background = color || 'rgba(255,245,225,.5)';
    el.flash.classList.remove('on');
    void el.flash.offsetWidth;
    el.flash.classList.add('on');
  }

  function shake(kind) {
    var cls = kind === 'lg' ? 'shake-lg' : 'shake-sm';
    el.app.classList.remove('shake-sm', 'shake-lg');
    void el.app.offsetWidth;
    el.app.classList.add(cls);
    window.setTimeout(function () { el.app.classList.remove(cls); }, 620);
  }

  function showBanner(main, sub, seconds) {
    if (bannerTimer) window.clearTimeout(bannerTimer);
    el.bannerMain.textContent = main;
    el.bannerSub.textContent = sub || '';
    el.banner.style.setProperty('--banner-dur', Math.max(1200, (seconds || 2) * 1000) + 'ms');
    el.banner.classList.remove('show');
    void el.banner.offsetWidth;
    el.banner.classList.add('show');
    var ms = Math.max(1200, (seconds || 2) * 1000);
    bannerTimer = window.setTimeout(function () {
      el.banner.classList.remove('show');
    }, ms + 60);
  }

  function roundBannerText(res, actions) {
    var d = res.damage;
    if (actions[0] === 'none' && actions[1] === 'none') {
      return { main: '双方未出招', sub: '未识别到明确状态 · 本次无动作' };
    }
    if (actions[0] === 'attack' && !res.attackValid[0] && actions[1] === 'attack' && !res.attackValid[1]) {
      return { main: '双双失效', sub: '双方能量不足 · 本次无伤害' };
    }
    if (d[0] > 0 && d[1] > 0) return { main: '双方命中', sub: '各 -1 HP · 同时结算' };
    if (d[0] > 0) return { main: '玄冰命中', sub: NAMES[0] + ' -1 HP' };
    if (d[1] > 0) return { main: '赤炎命中', sub: NAMES[1] + ' -1 HP' };
    if ((actions[0] === 'attack' && !res.attackValid[0]) ||
        (actions[1] === 'attack' && !res.attackValid[1])) {
      return { main: '能量不足', sub: '本次攻击未触发 · 先放松蓄能' };
    }
    return { main: '本次无伤害', sub: '能量在累积 · 等待下一击' };
  }

  /* =========================================================
     AI
     ========================================================= */
  function controller(player) {
    if (S.mode === 'ai') return player === 1 ? 'human' : 'ai';
    if (S.mode === 'demo') return 'ai';
    if (S.mode === 'ws') return player === 1 ? 'eeg' : 'ai';
    if (S.mode === 'net') {
      if (S.netRole === 'host') return player === 1 ? 'eeg' : 'peer';
      if (S.netRole === 'guest') return player === 2 ? 'eeg' : 'peer';
      return 'eeg';
    }
    return 'human';
  }

  function aiChoose(index) {
    // 电脑对手不随机：没能量就蓄能，有能量按固定节奏（约每 3 次判定攻击 1 次）
    if ((S.energy[index] || 0) < 1) return 'charge';
    return ((S.attempt + index) % 3 === 0) ? 'attack' : 'charge';
  }

  function planAI() {
    S.aiPlan = [];
    [1, 2].forEach(function (p) {
      if (controller(p) === 'ai') {
        S.aiPlan.push({
          player: p,
          at: 900,
          action: aiChoose(p - 1)
        });
      }
    });
  }

  function fireAIPlans(elapsed) {
    for (var i = 0; i < S.aiPlan.length; i++) {
      var plan = S.aiPlan[i];
      if (!plan.done && elapsed >= plan.at && !S.pending[plan.player - 1]) {
        plan.done = true;
        submitSelection(plan.player, plan.action, { source: 'ai' });
      }
    }
  }

  /* =========================================================
     主循环
     ========================================================= */
  function startLoop() {
    var last = 0;
    function loop(t) {
      requestAnimationFrame(loop);
      if (!last) last = t;
      var dt = t - last;
      last = t;

      if (S.paused) return;

      var netGuest = (S.mode === 'net' && S.netRole === 'guest');
      updateMatchClock();

      if (S.phaseDur > 0) {
        var elapsed = performance.now() - S.phaseStart;
        var remain = Math.max(0, S.phaseDur - elapsed);
        updateTimerDisplay(remain);

        if (S.phase === 'prepare') {
          var sec = Math.ceil(remain / 1000);
          if (sec <= 3 && sec > 0 && sec !== S.lastTick) {
            S.lastTick = sec;
            Sfx.play('tick');
          }
        }
        if (S.phase === 'stimulus' && !netGuest) {
          fireAIPlans(elapsed);
          if (Math.floor(elapsed / 250) !== Math.floor((elapsed - dt) / 250)) {
            renderReadyChips();
          }
          var decideAt = Math.min(R.RULES.DECIDE_MS, Math.max(0, S.phaseDur - 180));
          if (!S.tickDecided && elapsed >= decideAt) decideTick();
        }
        if (!netGuest && elapsed >= S.phaseDur) transition();
      }

      if (!netGuest && !S.over && S.phase !== 'idle' && S.phase !== 'over' &&
          S.phase !== 'prepare' && matchRemainMs() <= 0) {
        endMatch('time');
      }
    }
    requestAnimationFrame(loop);
  }

  function transition() {
    switch (S.phase) {
      case 'prepare': startTick(); break;
      case 'stimulus': if (!S.over) startTick(); break;
      default: break;
    }
  }

  /* =========================================================
     键盘 / 鼠标
     ========================================================= */
  function bindEvents() {
    if (el.btnEnter) el.btnEnter.addEventListener('click', function () {
      Sfx.unlock();
      Sfx.play('click');
      enterFromIntro();
    });
    el.btnStart.addEventListener('click', function () {
      Sfx.unlock();
      Sfx.play('click');
      enterFromIntro();
    });
    el.btnPause.addEventListener('click', function () {
      Sfx.play('click');
      togglePause();
    });
    el.btnRestart.addEventListener('click', function () {
      Sfx.play('click');
      startMatch();
    });
    $('#btnResume').addEventListener('click', function () { Sfx.play('click'); resumeGame(); });
    $('#btnPauseRestart').addEventListener('click', function () { Sfx.play('click'); startMatch(); });
    $('#btnAgain').addEventListener('click', function () {
      Sfx.play('click');
      if (S.mode === 'net' && S.netRole === 'guest') { toast('由主机重新开始'); return; }
      startMatch();
    });
    $('#btnHome').addEventListener('click', function () { Sfx.play('click'); returnHome(); });
    $('#btnResultLog').addEventListener('click', function () { Sfx.play('click'); openLog(); });
    var reportBtn = $('#btnResultReport');
    if (reportBtn) reportBtn.addEventListener('click', function () { Sfx.play('click'); exportReport(false); });

    el.modeGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('.mode-card');
      if (!btn) return;
      Sfx.play('click');
      openGuide(btn.dataset.mode);
    });
    if (el.btnGuideConfirm) el.btnGuideConfirm.addEventListener('click', function () {
      Sfx.play('click');
      confirmGuide();
    });
    if (el.btnGuideBack) el.btnGuideBack.addEventListener('click', function () {
      Sfx.play('click');
      closeGuide();
    });

    el.btnIntroSettings.addEventListener('click', function () { Sfx.play('click'); openSettings(); });
    if (el.btnIntroCheck) el.btnIntroCheck.addEventListener('click', function () { Sfx.play('click'); openCheck(); });
    if (el.btnCheckConnect) el.btnCheckConnect.addEventListener('click', function () {
      Sfx.play('click');
      wsWanted = true;
      disconnectWS();
      wsWanted = true;
      connectWS(cfg.wsUrl);
      toast('正在连接本机算法桥…');
    });
    if (el.btnCheckClose) el.btnCheckClose.addEventListener('click', function () {
      Sfx.play('click');
      closeModals();
    });
    if (el.connBadge) el.connBadge.addEventListener('click', function () { openCheck(); });
    var btnCheck = $('#btnCheck');
    if (btnCheck) btnCheck.addEventListener('click', function () { Sfx.play('click'); openCheck(); });
    el.btnSettings.addEventListener('click', function () { Sfx.play('click'); openSettings(); });
    el.btnLog.addEventListener('click', function () { Sfx.play('click'); openLog(); });
    el.btnSound.addEventListener('click', function () {
      cfg.sound = !cfg.sound;
      Sfx.setEnabled(cfg.sound);
      el.chkSound.checked = cfg.sound;
      el.btnSound.innerHTML = '<svg class="ic"><use href="#' + (cfg.sound ? 'i-sound' : 'i-mute') + '"></use></svg>';
      saveSettings();
      if (cfg.sound) { Sfx.unlock(); Sfx.play('click'); }
    });

    el.cards.forEach(function (card) {
      card.addEventListener('click', function () {
        Sfx.unlock();
        var p = Number(card.dataset.player);
        if (S.phase !== 'stimulus' || S.paused) return;
        if (S.mode === 'net') {
          if (S.netRole === 'guest') {
            if (p !== 2) { toast('P1 由主机控制', 'err'); return; }
            if (blockedAttack(2, card.dataset.action)) return;
            netSendInput(card.dataset.action);
          } else {
            if (p !== 1) { toast('P2 由对手控制', 'err'); return; }
            if (blockedAttack(1, card.dataset.action)) return;
            submitSelection(1, card.dataset.action, { source: 'mouse' });
          }
          return;
        }
        if (controller(p) !== 'human' && S.mode !== 'ws') {
          toast(NAMES[p - 1] + ' 由' + (controller(p) === 'ai' ? '电脑' : '脑电') + '控制', 'err');
          return;
        }
        if (blockedAttack(p, card.dataset.action)) return;
        submitSelection(p, card.dataset.action, { source: 'mouse' });
      });
    });

    if (el.netJoin) {
      el.netJoin.addEventListener('click', function () {
        Sfx.play('click');
        netJoinClick();
      });
    }
    if (el.netCancel) {
      el.netCancel.addEventListener('click', function () {
        Sfx.play('click');
        cancelNetLobby();
      });
    }

    el.btnConnect.addEventListener('click', function () {
      cfg.wsUrl = el.inputWs.value.trim() || DEFAULT_CFG.wsUrl;
      wsWanted = true;
      connectWS(cfg.wsUrl);
    });
    el.btnSaveSettings.addEventListener('click', saveSettingsFromModal);
    el.btnExport.addEventListener('click', exportLog);

    $$('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () {
        Sfx.play('click');
        closeModals();
      });
    });

    el.settingsModal.addEventListener('click', function (e) {
      if (e.target === el.settingsModal) closeModals();
    });
    el.logModal.addEventListener('click', function (e) {
      if (e.target === el.logModal) closeModals();
    });

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeunload', function () {
      if (ws) ws.close();
    });
  }

  function onKeyDown(e) {
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (e.key === 'Escape') {
      if (isModalOpen()) { closeModals(); return; }
      if (el.netOverlay && !el.netOverlay.classList.contains('hidden')) { cancelNetLobby(); return; }
      if (!el.intro.classList.contains('hidden')) return;
      if (S.phase !== 'idle' && S.phase !== 'over') {
        if (S.mode === 'net' && S.netRole === 'guest') { e.preventDefault(); toast('暂停由主机控制'); return; }
        e.preventDefault();
        togglePause();
      }
      return;
    }

    if (e.key === 'Enter' && el.netOverlay && !el.netOverlay.classList.contains('hidden')) {
      e.preventDefault();
      netJoinClick();
      return;
    }

    if (e.key === 'Enter' && !el.intro.classList.contains('hidden')) {
      e.preventDefault();
      Sfx.unlock();
      enterFromIntro();
      return;
    }

    if (S.phase !== 'stimulus' || S.paused || isModalOpen()) return;
    var key = e.key.toLowerCase();

    if (S.mode === 'net') {
      if (S.netRole === 'guest') {
        var guestMap = { j: 'attack', l: 'charge' };
        if (guestMap[key]) { e.preventDefault(); netSendInput(guestMap[key]); }
        return;
      }
      if (S.netRole === 'host') {
        var hostMap = { a: 'attack', d: 'charge' };
        if (hostMap[key]) {
          e.preventDefault();
          if (!blockedAttack(1, hostMap[key])) submitSelection(1, hostMap[key], { source: 'keyboard' });
        }
        return;
      }
    }

    var map1 = { a: 'attack', d: 'charge' };
    var map2 = { j: 'attack', l: 'charge' };
    if (map1[key] && controller(1) === 'human') {
      e.preventDefault();
      if (!blockedAttack(1, map1[key])) submitSelection(1, map1[key], { source: 'keyboard' });
    } else if (map1[key] && controller(1) === 'eeg') {
      e.preventDefault();
      if (!blockedAttack(1, map1[key])) submitSelection(1, map1[key], { source: 'keyboard_fallback' });
    } else if (map2[key] && controller(2) === 'human') {
      e.preventDefault();
      if (!blockedAttack(2, map2[key])) submitSelection(2, map2[key], { source: 'keyboard' });
    } else if (map2[key] && controller(2) === 'eeg') {
      e.preventDefault();
      if (!blockedAttack(2, map2[key])) submitSelection(2, map2[key], { source: 'keyboard_fallback' });
    }
  }

  /* =========================================================
     联机脑电对战（两台电脑各接一顶脑电帽）
     主机 = P1·祝融，唯一对局时钟；加入方 = P2·共工，只镜像渲染
     ========================================================= */
  /* =========================================================
     模式说明
     ========================================================= */
  var guideMode = 'keyboard';
  var GUIDE_RULES = [
    '每 3 秒判定一次脑电状态，一局 60 秒；一方英雄血量归零提前结束',
    '专注 → 攻击（消耗 1 能量）；放松 → 蓄能（能量 +1）',
    '攻击优先打敌方防御塔，塔倒后才能打英雄',
    '没有识别到明确状态时，本次不出招；血量高者获胜，血量相同比防御塔'
  ];
  var MODE_GUIDES = {
    keyboard: {
      kicker: 'MODE 01 · LOCAL 2P',
      name: '双人键盘对战',
      role: '两名真人 · P1 祝融 / P2 共工，同一台电脑',
      steps: [
        'P1 祝融：A 攻击 / D 蓄能',
        'P2 共工：J 攻击 / L 蓄能',
        '双方都不使用脑电，纯键盘对战'
      ]
    },
    ai: {
      kicker: 'MODE 02 · SOLO',
      name: '单人键盘对战',
      role: '一名真人 · P1 祝融，P2 由电脑控制',
      steps: [
        '你控制 P1 祝融：A 攻击 / D 蓄能',
        'P2 共工由电脑出招，不使用脑电',
        '先蓄能再攻击，60 秒后血量高者获胜'
      ]
    },
    demo: {
      kicker: 'MODE 03 · AUTO',
      name: '自动演示',
      role: '无人操作 · 双方由电脑控制',
      steps: [
        '双方由电脑自动出招',
        '用于观看技能、特效和结算',
        '点击开始游戏进入演示'
      ]
    },
    ws: {
      kicker: 'MODE 04 · SINGLE EEG',
      name: '单人脑电',
      role: '一名被试 · P1 祝融用脑电，P2 共工为电脑对手',
      steps: [
        '先启动本机算法桥，并让 MultiDevice 开始转发',
        '只有 P1 祝融读取脑电；P2 共工由电脑出招',
        '保持专注 → 攻击；放松下来 → 蓄能',
        '没有识别到明确状态，P1 本次真的不出招',
        '进入后点「检查」确认数据正常'
      ]
    },
    net: {
      kicker: 'MODE 05 · ONLINE EEG',
      name: '联机脑电对战',
      role: '两名被试 · 主机 P1 祝融 / 加入方 P2 共工，各用各的脑电',
      steps: [
        '两台电脑各接一顶脑电帽，各启动一个算法桥',
        '两台进入同一房间号，系统自动分配 P1 / P2',
        '主机点击开始后同步对战，暂停也由主机控制',
        '双方各自只解自己的脑电，没有识别就不出招'
      ]
    }
  };

  function openGuide(mode) {
    var g = MODE_GUIDES[mode] || MODE_GUIDES.keyboard;
    guideMode = mode;
    if (el.guideKicker) el.guideKicker.textContent = g.kicker;
    if (el.guideTitle) el.guideTitle.textContent = g.name;
    if (el.guideRole) el.guideRole.textContent = g.role;
    if (el.guideList) {
      el.guideList.innerHTML = g.steps.map(function (s) {
        return '<li>' + escHtml(s) + '</li>';
      }).join('');
    }
    if (el.guideRules) {
      el.guideRules.innerHTML = GUIDE_RULES.map(function (s) {
        return '<li>' + escHtml(s) + '</li>';
      }).join('');
    }
    $$('.mode-card').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    if (el.guideModal) el.guideModal.classList.remove('hidden');
  }

  function closeGuide() {
    if (el.guideModal) el.guideModal.classList.add('hidden');
    $$('.mode-card').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === cfg.mode);
    });
  }

  function confirmGuide() {
    cfg.mode = guideMode;
    S.mode = cfg.mode;
    saveSettings();
    applySettingsToUI();
    if (el.guideModal) el.guideModal.classList.add('hidden');
    if (el.intro) el.intro.classList.add('hidden');
    Sfx.unlock();
    enterFromIntro();
  }

  function enterFromIntro() {
    if (cfg.mode === 'net') {
      openNetLobby();
      return;
    }
    startMatch();
  }

  function setNetRoleClass() {
    if (!el.app) return;
    el.app.classList.toggle('net-host', S.mode === 'net' && S.netRole === 'host');
    el.app.classList.toggle('net-guest', S.mode === 'net' && S.netRole === 'guest');
    var lp = localPlayerId();
    el.app.classList.toggle('local-p1', lp === 1);
    el.app.classList.toggle('local-p2', lp === 2);
    if (el.roleBadge) el.roleBadge.textContent = identityLine(lp);
  }

  function localPlayerId() {
    if (S.mode !== 'net') return 1;
    if (S.netRole === 'guest') return 2;
    if (S.netRole === 'host') return 1;
    return 0;
  }

  function identityLine(lp) {
    if (!lp) return '身份待分配 · 匹配后显示';
    var prefix = S.mode === 'demo' ? '本机演示 · ' : '你是 ';
    return prefix + (lp === 2 ? 'P2 · 共工（玄渊之主）' : 'P1 · 祝融（赤炎之主）');
  }

  function identityBannerSub() {
    var lp = localPlayerId() || 1;
    return '你是 P' + lp + ' · ' + NAMES[lp - 1] + ' · 专注攻击 / 放松蓄能';
  }

  function openNetLobby() {
    if (!el.netOverlay) return;
    if (!cfg.netName) cfg.netName = '玩家' + (100 + Math.floor(Math.random() * 900));
    if (S.mode !== 'net') S.mode = 'net';
    el.netOverlay.classList.remove('hidden');
    el.netName.disabled = false;
    el.netRoom.disabled = false;
    el.netName.value = cfg.netName;
    el.netRoom.value = cfg.netRoom || '1';
    S.netStatus = 'off';
    S.netMatched = false;
    S.netRole = 'none';
    setNetRoleClass();
    updateNetLobbyUI();
    overlayOpen = true;
    ensureNetConnect();
  }

  function cancelNetLobby() {
    if (!el.netOverlay) return;
    el.netOverlay.classList.add('hidden');
    overlayOpen = false;
    S.netStatus = 'off';
    S.netMatched = false;
    S.netRole = 'none';
    setNetRoleClass();
    showIntro();
  }

  function netJoinClick() {
    if (S.netStatus === 'matched' && S.netRole === 'host') {
      startMatch();
      return;
    }
    if (S.netStatus === 'matched') return;
    if (S.netStatus === 'error' || S.netStatus === 'peer_lost') {
      S.netStatus = 'off';
      S.netMatched = false;
      el.netName.disabled = false;
      el.netRoom.disabled = false;
    }
    ensureNetConnect();
  }

  function ensureNetConnect() {
    wsWanted = true;
    if (!ws || ws.readyState > 1) connectWS(cfg.wsUrl);
    else if (ws.readyState === 1) sendNetLobby();
  }

  function sendNetLobby() {
    if (!el.netName) return;
    var name = (el.netName.value || '').trim() || ('玩家' + (100 + Math.floor(Math.random() * 900)));
    var room = (el.netRoom.value || '').trim() || '1';
    S.netName = name;
    S.netRoom = room;
    cfg.netName = name;
    cfg.netRoom = room;
    saveSettings();
    S.netStatus = 'waiting';
    S.netError = '';
    el.netName.value = name;
    el.netRoom.value = room;
    sendWS({ type: 'net_lobby', room: room, name: name });
    updateNetLobbyUI();
  }

  function updateNetLobbyUI() {
    if (!el.netStatusLine) return;
    var line = '';
    el.netJoin.disabled = false;
    el.netJoin.textContent = '进入房间';
    var locked = (S.netStatus === 'waiting' || S.netStatus === 'matched');
    el.netName.disabled = locked;
    el.netRoom.disabled = locked;

    if (wsStatus === 'connecting') {
      line = '正在连接本机解码桥…';
      el.netJoin.disabled = true;
      el.netJoin.textContent = '连接中…';
    } else if (wsStatus === 'error') {
      line = '解码桥未连接，请先启动本机的 bridge.py';
      el.netJoin.textContent = '重试连接';
    } else if (S.netStatus === 'off') {
      line = '填写昵称与房间号后进入房间';
    } else if (S.netStatus === 'waiting') {
      line = S.netRole === 'host'
        ? '房间 ' + S.netRoom + ' 已创建，等待对手加入…'
        : '正在加入房间 ' + S.netRoom + ' …';
      el.netJoin.disabled = true;
      el.netJoin.textContent = '等待中…';
    } else if (S.netStatus === 'matched') {
      if (S.netRole === 'host') {
        line = (S.netPeer ? S.netPeer + ' ' : '') + '已加入房间 ' + S.netRoom + ' · 你是 P1 祝融';
        el.netJoin.disabled = false;
        el.netJoin.textContent = '开始战斗';
      } else {
        line = '已加入主机' + (S.netPeer ? '（' + S.netPeer + '）' : '') + '的房间 · 你是 P2 共工';
        el.netJoin.disabled = true;
        el.netJoin.textContent = '等待主机开始';
      }
    } else if (S.netStatus === 'error') {
      line = '联机失败：' + (S.netError || '请检查房间号与主机地址');
      el.netJoin.textContent = '重试';
    } else if (S.netStatus === 'peer_lost') {
      line = '对手已断开，等待重连…';
      el.netJoin.textContent = '重新进入';
      el.netJoin.disabled = false;
    }
    el.netStatusLine.textContent = line;
  }

  function handleNetStatus(msg) {
    var state = msg.state;
    if (msg.player === 1 || msg.player === 2) {
      S.netRole = msg.player === 1 ? 'host' : 'guest';
      setNetRoleClass();
      announceMode();
    }
    if (msg.peerName) S.netPeer = msg.peerName;
    if (msg.room) S.netRoom = msg.room;

    if (state === 'matched') {
      S.netMatched = true;
      S.netStatus = 'matched';
      S.netError = '';
      toast(S.netRole === 'host'
        ? ((S.netPeer || '对手') + ' 已加入房间')
        : '已加入主机房间');
      logEvent('net_matched', { role: S.netRole, room: S.netRoom, peer: S.netPeer });
      updateNetLobbyUI();
      updateHint();
    } else if (state === 'waiting') {
      S.netMatched = false;
      S.netStatus = 'waiting';
      updateNetLobbyUI();
    } else if (state === 'error') {
      S.netMatched = false;
      S.netStatus = 'error';
      S.netError = msg.detail || msg.reason || '连接失败';
      toast('联机失败：' + S.netError, 'err');
      logEvent('net_error', { detail: S.netError });
      updateNetLobbyUI();
    } else if (state === 'peer_lost') {
      S.netMatched = false;
      S.netError = msg.detail || '对手已断开';
      logEvent('net_peer_lost', { role: S.netRole });
      if (S.phase === 'idle' || S.phase === 'over') {
        S.netStatus = 'peer_lost';
        updateNetLobbyUI();
        return;
      }
      if (S.netRole === 'host') {
        S.netStatus = 'peer_lost';
        pauseGame('peer');
        updateNetLobbyUI();
      } else {
        guestShowDisconnect();
      }
    }
  }

  function netSendInput(action) {
    if (S.mode !== 'net' || S.netRole !== 'guest' || !S.netMatched) return false;
    if (S.phase !== 'stimulus' || S.paused) return false;
    if (blockedAttack(2, action)) return false;
    if (!sendWS({ type: 'net_input', action: action })) {
      toast('未连接解码桥', 'err');
      return false;
    }
    S.pending[1] = { action: action, source: 'keyboard', confidence: null, dataId: null, at: Date.now() };
    Sfx.play('lock');
    renderReadyChips();
    renderPanelStatus();
    logEvent('net_input', { action: action });
    return true;
  }

  function netBroadcast() {
    if (S.mode !== 'net' || S.netRole !== 'host' || !S.netMatched) return;
    if (S.phase === 'idle') return;
    var remain = S.phaseDur > 0
      ? Math.max(0, S.phaseDur - (performance.now() - S.phaseStart))
      : 0;
    var snap = {
      type: 'net_state',
      room: S.netRoom,
      phase: S.phase,
      paused: S.paused,
      round: S.round,
      attempt: S.attempt,
      hp: S.hp.slice(),
      energy: S.energy.slice(),
      tower: S.tower.slice(),
      pending: S.pending.map(function (p) { return p ? p.action : null; }),
      actions: S.actions.slice(),
      phaseTotal: S.phaseDur,
      remain: Math.round(remain),
      matchRemain: Math.round(matchRemainMs()),
      result: S.result ? {
        attackValid: S.result.attackValid.slice(),
        damage: S.result.damage.slice(),
        towerDamage: S.result.towerDamage.slice(),
        preHP: S.result.preHP.slice(),
        preEnergy: S.result.preEnergy.slice(),
        preTower: S.result.preTower.slice(),
        tower: S.result.tower.slice()
      } : null,
      over: S.over,
      winner: S.winner,
      reason: S.reason,
      ts: Date.now()
    };
    sendWS(snap);
  }

  function startNetHeartbeat() {
    stopNetHeartbeat();
    netNetTimer = window.setInterval(netBroadcast, 500);
  }

  function stopNetHeartbeat() {
    if (netNetTimer) {
      window.clearInterval(netNetTimer);
      netNetTimer = 0;
    }
  }

  function netBeginMatchView() {
    hideOverlays();
    if (el.netOverlay) el.netOverlay.classList.add('hidden');
    el.app.classList.add('in-match');
    S.mode = 'net';
    S.netLastStimKey = '';
    S.netAnchored = false;
    S.matchRemainView = null;
    overlayOpen = false;
    S.matchStart = Date.now();
    S.matchId = 'net-' + S.matchStart.toString(36);
    S.tower = [R.RULES.START_TOWER_HP, R.RULES.START_TOWER_HP];
    S.log = emptyLog();
    S.log.meta.startedAt = new Date().toISOString();
    S.log.meta.mode = 'net';
    S.log.meta.device.wsUrl = cfg.wsUrl;
    el.btnStart.disabled = true;
    el.btnPause.disabled = true;
    el.btnRestart.disabled = true;
    el.btnPause.textContent = '暂停（主机）';
    setNetRoleClass();
    FX.setAmbient(true);
    logEvent('net_match_start', { role: 'guest', room: S.netRoom });
  }

  function applyNetSnapshot(snap) {
    if (!snap || !snap.phase) return;
    if (S.netRole !== 'guest') return;

    var prevPhase = S.phase;
    var prevKey = S.round + '-' + S.attempt + '-' + S.phase;
    var nextKey = snap.round + '-' + snap.attempt + '-' + snap.phase;
    var phaseChanged = prevKey !== nextKey;
    var pausedChanged = (S.paused !== !!snap.paused);

    if (S.phase === 'idle' && snap.phase !== 'idle') netBeginMatchView();

    var prevActions = S.actions.slice();
    var prevResult = S.result;

    S.round = Number(snap.round) || 1;
    S.attempt = Number(snap.attempt) || 0;
    S.hp = (snap.hp || S.hp).slice();
    S.energy = (snap.energy || S.energy).slice();
    S.tower = (snap.tower || S.tower).slice();
    S.pending = (snap.pending || [null, null]).map(function (a) {
      return a ? { action: a, source: 'peer', confidence: null, dataId: null, at: Date.now() } : null;
    });
    S.actions = (snap.actions || [null, null]).slice();
    S.result = snap.result || null;
    S.over = !!snap.over;
    S.winner = (snap.winner === undefined ? null : snap.winner);
    S.reason = snap.reason || null;
    S.paused = !!snap.paused;
    if (snap.matchRemain !== undefined && snap.matchRemain !== null) {
      S.matchRemainView = Math.max(0, Number(snap.matchRemain) || 0);
      S.matchViewAt = performance.now();
    }

    S.phase = snap.phase;
    S.phaseDur = Number(snap.phaseTotal) || 0;
    if (S.phaseDur > 0) {
      // 只在阶段/暂停状态变化时重新对时，避免心跳打断动画
      if (phaseChanged || pausedChanged || !S.netAnchored) {
        var remain = Math.max(0, Number(snap.remain) || 0);
        S.phaseStart = performance.now() - (S.phaseDur - remain);
        S.netAnchored = true;
      }
    } else {
      S.phaseStart = performance.now();
      S.netAnchored = false;
    }
    el.app.dataset.phase = S.phase;

    if (S.paused) guestShowPause();
    else guestHidePause();

    renderHUD(true);
    renderPhase();
    renderAttemptTag();

    if (phaseChanged) onGuestPhase(prevPhase, snap);

    var actionChanged = prevActions[0] !== S.actions[0] || prevActions[1] !== S.actions[1];
    var hasAction = S.actions[0] !== 'none' || S.actions[1] !== 'none';
    if (actionChanged && hasAction && S.result && S.result !== prevResult) {
      S.lastActions = S.actions.slice();
      clearCallouts();
      markCards();
      playTickEffects();
      var m = roundBannerText(S.result, S.actions);
      showBanner(m.main, m.sub, 1.5);
    }

    if (S.phase === 'stimulus' && !S.paused) {
      var stimKey = S.round + '-' + S.attempt;
      if (S.netLastStimKey !== stimKey) {
        S.netLastStimKey = stimKey;
        sendWS({
          type: 'stimulus_on',
          round: S.round,
          attempt: S.attempt,
          windowMs: Math.max(1200, Math.round(S.phaseDur - (performance.now() - S.phaseStart))),
          t0: Date.now(),
          freqs: freqMap(),
          players: [2]
        });
        logEvent('net_stimulus', { round: S.round, attempt: S.attempt });
      }
    }
    if (prevPhase === 'stimulus' && S.phase !== 'stimulus') {
      sendWS({ type: 'stimulus_off', round: S.round, attempt: S.attempt, t1: Date.now() });
    }

    if (S.phase === 'over') {
      if (prevPhase !== 'over') showResult();
    } else if (!el.result.classList.contains('hidden')) {
      el.result.classList.add('hidden');
    }

    updateHint();
  }

  function onGuestPhase(prev, snap) {
    var phase = snap.phase;
    if (phase === 'prepare') {
      clearCallouts();
      clearDamage();
      resetCards();
      resetFighter();
      el.result.classList.add('hidden');
      showBanner('准备开始', identityBannerSub(), 2.4);
    } else if (phase === 'stimulus') {
      resetCards();
      clearCallouts();
      el.cards.forEach(function (c) { c.classList.add('armed'); });
    } else if (phase === 'over') {
      el.cards.forEach(function (c) {
        c.classList.remove('armed', 'revealed', 'dimmed', 'flicker-on');
        c.classList.add('locked');
      });
    }
  }

  function guestShowPause() {
    var panel = document.querySelector('.pause-panel');
    if (panel) panel.classList.add('net-lock');
    el.pauseKicker.textContent = 'HOST PAUSED';
    el.pauseTitle.textContent = '战 斗 暂 停';
    el.pauseText.textContent = '主机已暂停，等待主机继续。';
    el.pauseOverlay.classList.remove('hidden');
  }

  function guestHidePause() {
    var panel = document.querySelector('.pause-panel');
    if (panel) panel.classList.remove('net-lock');
    if (S.phase !== 'over') el.pauseOverlay.classList.add('hidden');
  }

  function guestShowDisconnect() {
    S.paused = true;
    var panel = document.querySelector('.pause-panel');
    if (panel) panel.classList.add('net-lock');
    el.pauseKicker.textContent = 'RECONNECTING';
    el.pauseTitle.textContent = '与 主 机 断 开';
    el.pauseText.textContent = '正在自动重连，请稍候。连接恢复后会自动继续。';
    el.pauseOverlay.classList.remove('hidden');
    Sfx.play('pause');
  }

  /* =========================================================
     设置 / 日志弹窗
     ========================================================= */
  function openSettings() {
    if (S.phase !== 'idle' && S.phase !== 'over' && !S.paused) {
      pauseGame('manual');
      S.modalPause = true;
    }
    el.inputWs.value = cfg.wsUrl;
    el.selMode.value = cfg.mode;
    el.chkSound.checked = cfg.sound;
    $('#docWs').textContent = cfg.wsUrl;
    el.settingsModal.classList.remove('hidden');
    overlayOpen = true;
    updateWSStatusText();
  }

  function saveSettingsFromModal() {
    var newMode = el.selMode.value;
    var newUrl = el.inputWs.value.trim() || DEFAULT_CFG.wsUrl;
    var urlChanged = newUrl !== cfg.wsUrl;

    cfg.mode = newMode;
    cfg.wsUrl = newUrl;
    cfg.sound = el.chkSound.checked;
    S.mode = cfg.mode;

    saveSettings();
    applySettingsToUI();
    if (cfg.mode === 'ws') {
      wsWanted = true;
      if (urlChanged || !ws || ws.readyState > 1) connectWS(cfg.wsUrl);
    } else if (cfg.mode === 'net') {
      wsWanted = true;
      if (urlChanged || !ws || ws.readyState > 1) connectWS(cfg.wsUrl);
    } else {
      wsWanted = false;
      updateWSBadge();
    }
    closeModals();
    toast('设置已保存');
  }

  function closeModals() {
    el.settingsModal.classList.add('hidden');
    el.logModal.classList.add('hidden');
    if (el.checkModal) el.checkModal.classList.add('hidden');
    overlayOpen = false;
    if (S.modalPause) {
      S.modalPause = false;
      if (S.paused) resumeGame();
    }
  }

  function isModalOpen() {
    return !el.settingsModal.classList.contains('hidden')
      || !el.logModal.classList.contains('hidden')
      || (el.checkModal && !el.checkModal.classList.contains('hidden'));
  }

  function sourceName(s) {
    return { tcp: 'TCP 转发（MultiDevice）', bdf: 'BDF 文件', synth: '合成脑电', sim: '模拟' }[s] || (s || '未知');
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function checkRow(ok, label, value, tip) {
    return '<div class="check-row ' + (ok ? 'ok' : 'bad') + '">'
      + '<span class="check-dot"></span>'
      + '<span class="check-label">' + escHtml(label) + '</span>'
      + '<span class="check-value">' + escHtml(value) + '</span>'
      + (tip ? '<span class="check-tip">' + escHtml(tip) + '</span>' : '')
      + '</div>';
  }

  function openCheck() {
    if (!el.checkModal) return;
    if (S.phase !== 'idle' && S.phase !== 'over' && !S.paused) {
      pauseGame('manual');
      S.modalPause = true;
    }
    el.checkModal.classList.remove('hidden');
    overlayOpen = true;
    if (wsStatus !== 'open') {
      wsWanted = true;
      connectWS(cfg.wsUrl);
    } else {
      sendWS({ type: 'diag_request' });
    }
    renderCheck();
  }

  function renderCheck() {
    if (!el.checkGrid) return;
    var d = S.diag;
    var wsOk = wsStatus === 'open';
    var rows = [];
    rows.push(checkRow(wsOk, '游戏 ↔ 算法桥',
      wsOk ? '已连接' : (wsStatus === 'connecting' ? '连接中…' : '未连接'),
      wsOk ? '' : '点下方“连接 / 重连”'));

    if (!d) {
      el.checkGrid.innerHTML = rows.join('');
      el.checkOverall.textContent = wsOk ? '已连接，等待桥上报诊断…' : '算法桥未连接';
      el.checkOverall.className = 'check-overall ' + (wsOk ? 'warn' : 'bad');
      el.checkHint.textContent = '桥启动后会自动上报；若一直无数据，先看 MultiDevice 是否已开始转发。';
      return;
    }

    var srcOk = d.source !== 'sim';
    rows.push(checkRow(!!d.version && srcOk, '数据源', sourceName(d.source)
      + (d.streamPlayer ? ' · 本机数据 → P' + d.streamPlayer : '')
      + ' · ' + (d.version ? '桥 ' + d.version : '桥版本未知（旧进程）'),
      !d.version
        ? '这个桥不是最新代码：关掉旧窗口重新启动，第一行必须显示 [版本] 解码桥 2026-12-06-j；看不到就说明启动的是另一个文件夹里的旧副本'
        : (srcOk ? '' : '当前是 --source sim 纯模拟，会替 P1 随机出招，不能用于单人脑电实验')));
    (d.tcp || []).forEach(function (t) {
      var ok = t.clients > 0 && (t.frames > 0 || t.packets > 0);
      var detail = '';
      if (t.types && Object.keys(t.types).length) detail = '类型 ' + Object.keys(t.types).join('/');
      if (t.lens && t.lens.length) detail += (detail ? ' · ' : '') + '载荷 ' + t.lens.join('/') + 'B';
      var derr = t.decodeErrors || t.cbErrors || 0;
      var tip = '';
      if (t.clients === 0) tip = 'MultiDevice 没有连入这个端口';
      else if (t.packets === 0) tip = '已连入但收不到完整数据包：检查转发格式/帧头/校验和';
      else if (derr) tip = '解析报错 ' + derr + ' 次：' + (t.lastError || '看控制台堆栈');
      else if (!t.frames) {
        if (t.short) tip = '有 ' + t.short + ' 个包载荷不足 3 字节，不是 24bit 采样格式：' + detail;
        else if (t.mismatch) tip = '有 ' + t.mismatch + ' 个包通道数对不上被跳过：' + detail;
        else tip = '包能收到但没有采样点：' + (detail || '检查包类型/包长');
      }
      else if (t.frames > 0 && !t.delivered) tip = '解析出帧但没送进解码：看桥控制台的报错';
      else if (t.cbErrors) tip = '送入解码时出错 ' + t.cbErrors + ' 次：' + (t.lastError || '');
      else if (t.bad > 50) tip = '坏包较多：检查字节序/校验和/包长';
      rows.push(checkRow(ok, '转发端口 ' + t.port,
        '客户端 ' + t.clients + ' · 包 ' + t.packets + ' · 坏包 ' + t.bad
        + ' · ' + t.rate + ' 帧/秒 · 解析 ' + (t.frames || 0) + ' 帧'
        + ' · 送入 ' + (t.delivered || 0) + ' 帧'
        + ' · ' + (t.channels ? t.channels + ' 通道' : '通道未判定')
        + (t.width ? ' · ' + (t.width * 8) + 'bit' + (t.endian === 'little' ? '小端' : '大端') : '')
        + (t.calScore ? ' · 连续性 ' + t.calScore : ''), tip));
    });

    rows.push(checkRow(d.paradigm === 'state', '解码范式',
      d.paradigm === 'state'
        ? '放松 / 专注（单人脑电）'
        : (d.paradigm ? 'SSVEP 备用范式（' + d.paradigm + '）' : '未知'),
      d.paradigm === 'state'
        ? ''
        : '单人脑电请用 python bridge.py --paradigm state 启动；SSVEP 范式会按频率判招，不是思维控制'));

    var phaseName = { idle: '待机', prepare: '准备', stimulus: '判定中', over: '结束' }[S.phase] || S.phase;
    rows.push(checkRow(true, '游戏状态',
      '第 ' + S.attempt + ' 次判定 · ' + phaseName
      + ' · P1 ' + (S.pending[0] ? (S.pending[0].action === 'none' ? '未识别' : '已识别') : '等待')
      + ' / P2 ' + (S.pending[1] ? (S.pending[1].action === 'none' ? '未识别' : '已识别') : '等待'),
      S.phase === 'idle' ? '待机中，数据正常即可开始' : ''));

    var lp = localPlayerId();
    var order = (S.mode === 'net' && S.netRole === 'none') ? [1, 2] : [lp || 1];
    order.forEach(function (p) {
      var ps = (d.players || {})[String(p)] || {};
      var live = ps.frames > 0 && ps.age !== null && ps.age !== undefined && ps.age < 3;
      var dropTxt = ps.drops ? ' · 丢弃 ' + ps.drops + ' 帧' + (ps.lastDrop ? '（' + ps.lastDrop + '）' : '') : '';
      rows.push(checkRow(live, 'P' + p + ' ' + NAMES[p - 1] + ' 数据流',
        live ? (ps.frames + ' 帧 · ' + ps.fs + ' Hz · ' + ps.channels + ' 通道 · 最后 ' + ps.age + 's 前' + dropTxt)
          : ('无新数据' + (ps.age !== null && ps.age !== undefined ? ' · 最后 ' + ps.age + 's 前' : '') + dropTxt),
        live ? '' : ((d.streamPlayer && d.streamPlayer !== p)
          ? '本机数据当前送往 P' + d.streamPlayer + '，这页看的是 P' + p + '：把页面模式与桥角色对齐'
          : '检查 MultiDevice 转发、端口和采样率')));
      var sigOk = !!ps.finite && ps.rms > 1e-9;
      var near = (ps.peak || 0) >= 8000000;
      rows.push(checkRow(sigOk, 'P' + p + ' 信号幅度',
        'RMS ' + (ps.rms === undefined ? '—' : ps.rms) + ' · 峰值 ' + (ps.peak === undefined ? '—' : ps.peak),
        'RMS 只作参考，数值偏大不影响相对功率解码（仅提示，不拦截）'));
      rows.push(checkRow(true, 'P' + p + ' 量程', near ? '接近 24bit 上限（仅提示，不拦截）' : '正常',
        '峰值偏高（电极偏置/增益）不影响相对功率解码；想更稳可把增益调小一档'));
      rows.push(checkRow(!!ps.baseReady, 'P' + p + ' 静息态基线',
        ps.baseReady
          ? ('已固定 α 相对功率 ' + fmtNum(ps.base, 3) + '（全程不再变化）')
          : ('采集中 ' + fmtNum(ps.restProgress, 1) + '/' + fmtNum(ps.restSeconds, 0) + ' 秒 · 先闭眼放松'),
        ps.baseReady ? '' : '开局先安静放松 10 秒，桥用这 10 秒的 alpha 定基线，之后全程固定、不再漂移'));
      var dec = (d.decode || {})[String(p)];
      if (dec) {
        var note = '';
        if (dec.accepted && dec.action === 'attack' && (S.energy[p - 1] || 0) < 1) {
          note = '（当前 0 能量，本次攻击不会触发）';
        }
        var stateTxt = '';
        if (dec.paradigm === 'state' && dec.state) {
          stateTxt = ' · α/基线 ' + fmtNum(dec.state.ratio) + ' · 专注 ' + fmtNum(dec.state.focus, 0) + '%'
            + ' · 放松 ' + fmtNum(dec.state.relax, 0) + '%';
        }
        rows.push(checkRow(!!dec.accepted, 'P' + p + ' 最近解码',
          (dec.accepted ? '识别为 ' + actionText(dec.action) : '未识别')
          + ' · 置信度 ' + fmtConf(dec.confidence)
          + stateTxt
          + (dec.reason ? ' · ' + dec.reason : '') + note,
          dec.accepted ? '' : '本次不出招；若一直无法识别，先看下面实时状态与信号幅度'));
      } else {
        rows.push(checkRow(true, 'P' + p + ' 最近解码', '还没有判决记录', '第一次判定后这里会显示'));
      }
      var lv = (d.live || {})[String(p)];
      if (lv && !lv.error) {
        if (lv.paradigm === 'state') {
          var lvAction = lv.action === 'attack' ? '专注·攻击' : lv.action === 'charge' ? '放松·蓄能' : '状态不明确';
          rows.push(checkRow(!!lv.accepted, 'P' + p + ' 实时状态（最近3秒）',
            lvAction
            + ' · α ' + fmtNum(lv.alpha, 3) + ' / 基线 ' + fmtNum(lv.baseline, 3)
            + ' · 专注 ' + fmtNum(lv.focus, 0) + '% · 放松 ' + fmtNum(lv.relax, 0) + '%'
            + (lv.fs ? ' · ' + lv.fs + 'Hz' : '')
            + (lv.reason && !lv.accepted ? ' · ' + lv.reason : ''),
            '放松时 alpha 相对功率应升高、专注时下降；两组数值都不动就检查电极接触和参考'));
        } else {
          var rt = lv.rho || {};
          var rhoTxt = Object.keys(rt).sort(function (a, b) { return Number(a) - Number(b); })
            .map(function (k) { return k + 'Hz=' + rt[k]; }).join(' / ');
          rows.push(checkRow(!!lv.accepted, 'P' + p + ' 实时解码（最近3秒）',
            (lv.accepted ? '命中 ' + lv.best + 'Hz' : '未达阈值')
            + (rhoTxt ? ' · ρ ' + rhoTxt : '')
            + (lv.fs ? ' · ' + lv.fs + 'Hz' : '')
            + (lv.reason && !lv.accepted ? ' · ' + lv.reason : ''),
            '当前为 SSVEP 备用范式，需要注视对应频率的闪烁目标'));
        }
      }
    });

    if (S.mode === 'net' || (d.net && d.net !== 'none')) {
      var role = S.netRole === 'host' ? '主机 P1' : S.netRole === 'guest' ? '加入方 P2' : '未分配';
      var bridgeRole = d.net === 'host' ? '桥=主机' : d.net === 'guest' ? '桥=加入方' : '桥=单机';
      var netOk = S.mode === 'net' ? S.netRole !== 'none' : true;
      rows.push(checkRow(netOk, '联机',
        role + '（' + bridgeRole + (d.matched ? ' · 已匹配' : ' · 等待匹配') + '）'
        + (d.room ? ' · 房间 ' + d.room : '') + ' · 对手' + (d.peer ? '已连接' : '未连接')
        + (S.mode === 'net' ? '' : ' · 本页为单人脑电，不使用联机'), ''));
    }

    el.checkGrid.innerHTML = rows.join('');
    var lps = (d.players || {})[String(lp || 1)] || {};
    var ready = wsOk && !!d.version && d.paradigm === 'state' && d.source !== 'sim'
      && lps.frames > 0 && lps.age !== null && lps.age < 3
      && lps.rms > 1e-9 && lps.baseReady;
    el.checkOverall.textContent = ready ? '检查通过：可以开始' : '还没准备好：看下面的红色项';
    el.checkOverall.className = 'check-overall ' + (ready ? 'ok' : 'bad');
    el.checkHint.textContent = ready
      ? '如果仍然频繁出现“未识别”，看“最近解码”的原因和实时状态里的 alpha 数值。'
      : '按红色项逐条排查；仍不行把这页的数值截图给开发。';
  }

  function openLog() {
    if (S.phase !== 'idle' && S.phase !== 'over' && !S.paused) {
      pauseGame('manual');
      S.modalPause = true;
    }
    renderLog();
    el.logModal.classList.remove('hidden');
    overlayOpen = true;
  }

  function renderLog() {
    var rounds = S.log ? S.log.rounds : [];
    if (!rounds.length) {
      el.logRounds.innerHTML = '<div class="log-empty">本局还没有判定记录</div>';
    } else {
      var html = '<div class="log-row head"><span>判定</span><span>P1 · 祝融</span><span>P2 · 共工</span><span>结果</span></div>';
      rounds.forEach(function (r) {
        var resultTxt;
        if (r.winner === 0 && r.over) resultTxt = '<span class="win">平局</span>';
        else if (r.winner) resultTxt = '<span class="win">' + NAMES[r.winner - 1] + ' 胜势</span>';
        else if (r.p1.damageTaken + r.p2.damageTaken > 0) resultTxt = 'P1 -' + r.p1.damageTaken + ' / P2 -' + r.p2.damageTaken;
        else resultTxt = '无伤害';
        html += '<div class="log-row">' +
          '<b>#' + r.tick + '</b>' +
          '<span>' + (r.p1.skill || '未出招') + '</span>' +
          '<span>' + (r.p2.skill || '未出招') + '</span>' +
          '<span>' + resultTxt + '</span>' +
          '</div>';
      });
      el.logRounds.innerHTML = html;
    }

    var events = (S.log && S.log.events) ? S.log.events.slice(-80) : [];
    if (!events.length) {
      el.logEvents.innerHTML = '<div class="log-empty">暂无事件</div>';
    } else {
      el.logEvents.innerHTML = events.map(function (ev) {
        return '<div><span class="ev-t">' + ev.time + '</span> <span class="ev-k">' + ev.type + '</span> ' + escapeHtml(JSON.stringify(ev.data)) + '</div>';
      }).join('');
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var SOURCE_TEXT = {
    eeg: '脑电识别',
    ai: '电脑选择',
    default: '系统默认',
    keyboard: '键盘选择',
    keyboard_fallback: '键盘兜底',
    mouse: '鼠标选择',
    peer: '对手',
    api: '接口选择',
    none: '未识别'
  };

  function sourceText(src) {
    if (!src) return '未知';
    return SOURCE_TEXT[src] || src;
  }

  function actionText(a) {
    return R.actionName(a || 'none');
  }

  function fmtConf(v) {
    return (typeof v === 'number' && isFinite(v)) ? v.toFixed(2) : '—';
  }

  function fmtNum(v, digits) {
    return (typeof v === 'number' && isFinite(v)) ? v.toFixed(digits === undefined ? 3 : digits) : '—';
  }

  function reasonText(reason) {
    return {
      ko: '击破对手',
      'double-ko': '同归于尽',
      time: '60 秒时间到'
    }[reason] || (reason || '—');
  }

  function buildReportMd() {
    var rounds = (S.log && S.log.rounds) || [];
    var lines = [];
    lines.push('# 脑控攻防竞技场 · 对局报告');
    lines.push('');
    lines.push('- 对局编号：' + (S.matchId || '—'));
    lines.push('- 模式：' + (S.mode === 'net'
      ? '联机脑电对战（' + (S.netRole === 'host' ? '主机 P1' : '加入方 P2') + '，房间 ' + S.netRoom + '）'
      : ({ keyboard: '双人键盘对战', ai: '单人键盘对战', demo: '自动演示', ws: '单人脑电' }[cfg.mode] || cfg.mode)));
    lines.push('- 开始：' + (S.log && S.log.meta.startedAt ? S.log.meta.startedAt : '—'));
    lines.push('- 结束：' + (S.log && S.log.meta.endedAt ? S.log.meta.endedAt : '—'));
    lines.push('- 结果：' + (S.winner === 0 ? '平局' : S.winner ? NAMES[S.winner - 1] + ' 胜' : '—')
      + '（' + reasonText(S.reason) + '）');
    lines.push('- 判定次数：' + S.attempt + ' 次（每 3 秒一次，一局 60 秒）');
    lines.push('- 最终 HP：P1 ' + S.hp[0] + ' / P2 ' + S.hp[1]);
    lines.push('- 最终能量：P1 ' + S.energy[0] + ' / P2 ' + S.energy[1]);
    lines.push('- 最终防御塔：P1 ' + S.tower[0] + ' / P2 ' + S.tower[1]);
    lines.push('');
    lines.push('> 规则说明：专注信号 → 攻击（消耗 1 能量），放松信号 → 蓄能（+1 能量）；攻击优先打敌方防御塔，塔倒后才打英雄；未识别到明确状态时本次不出招，不做随机补选。');
    lines.push('');
    lines.push('## 每次判定与来源');
    lines.push('');
    lines.push('| 判定 | P1 出招 | P1 来源 | P1 置信度 | P2 出招 | P2 来源 | P2 置信度 | HP（P1/P2） | 塔（P1/P2） | 能量（P1/P2） |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    if (!rounds.length) {
      lines.push('| — | — | — | — | — | — | — | — | — | — |');
    }
    rounds.forEach(function (r) {
      lines.push('| ' + r.tick
        + ' | ' + actionText(r.p1.action) + ' | ' + sourceText(r.p1.source) + ' | ' + fmtConf(r.p1.confidence)
        + ' | ' + actionText(r.p2.action) + ' | ' + sourceText(r.p2.source) + ' | ' + fmtConf(r.p2.confidence)
        + ' | ' + r.p1.hpAfter + ' / ' + r.p2.hpAfter
        + ' | ' + r.p1.towerAfter + ' / ' + r.p2.towerAfter
        + ' | ' + r.p1.energyAfter + ' / ' + r.p2.energyAfter + ' |');
    });
    lines.push('');
    lines.push('## 来源统计');
    lines.push('');
    var stats = { 1: {}, 2: {} };
    rounds.forEach(function (r) {
      [1, 2].forEach(function (p) {
        var k = sourceText(r['p' + p].source);
        stats[p][k] = (stats[p][k] || 0) + 1;
      });
    });
    [1, 2].forEach(function (p) {
      var parts = Object.keys(stats[p]).map(function (k) { return k + ' ' + stats[p][k]; });
      lines.push('- P' + p + ' ' + NAMES[p - 1] + '：' + (parts.length ? parts.join('，') : '—'));
    });
    lines.push('');
    lines.push('## 逐次明细');
    lines.push('');
    rounds.forEach(function (r) {
      lines.push('- 第 ' + r.tick + ' 次判定：P1 出招 ' + actionText(r.p1.action) + '（' + sourceText(r.p1.source)
        + '），P2 出招 ' + actionText(r.p2.action) + '（' + sourceText(r.p2.source)
        + '）；P1 受伤 ' + r.p1.damageTaken + '，P2 受伤 ' + r.p2.damageTaken + '。');
    });
    lines.push('');
    lines.push('---');
    lines.push('生成时间：' + new Date().toLocaleString('zh-CN'));
    return lines.join('\n');
  }

  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  function exportReport(auto) {
    if (S.mode === 'net' && S.netRole === 'guest') return false;
    if (!S.log || !S.log.rounds || !S.log.rounds.length) {
      if (!auto) toast('本局还没有可导出的判定记录', 'err');
      return false;
    }
    var d = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var name = 'bci-duel-report-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
      + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.md';
    downloadText(name, buildReportMd(), 'text/markdown;charset=utf-8');
    if (!auto) toast('报告已导出');
    logEvent('report_exported', { rounds: S.log.rounds.length, auto: !!auto });
    return true;
  }

  function exportLog() {
    var data = {
      exportedAt: new Date().toISOString(),
      settings: {
        mode: cfg.mode, wsUrl: cfg.wsUrl,
        sound: cfg.sound
      },
      match: {
        id: S.matchId || null,
        start: S.log.meta.startedAt,
        end: S.log.meta.endedAt,
        winner: S.winner,
        reason: S.reason,
        hp: S.hp.slice(),
        energy: S.energy.slice(),
        ticks: S.attempt
      },
      log: S.log
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    var d = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    a.href = URL.createObjectURL(blob);
    a.download = 'bci-duel-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('日志已导出');
  }

  /* =========================================================
     WebSocket 单人脑电
     ========================================================= */
  function freqMap() {
    return { attack: 6, charge: 15 };
  }

  function connectWS(url) {
    url = url || cfg.wsUrl;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
      if (ws.url === url) return;
    }
    if (ws) {
      try { ws.onclose = null; ws.close(); } catch (e) { /* ignore */ }
      ws = null;
    }
    if (wsRetryTimer) { window.clearTimeout(wsRetryTimer); wsRetryTimer = 0; }

    setWSStatus('connecting');
    var sock;
    try {
      sock = new WebSocket(url);
    } catch (e) {
      setWSStatus('error');
      toast('脑电服务地址无效', 'err');
      return;
    }
    ws = sock;

    sock.onopen = function () {
      setWSStatus('open');
      logEvent('ws_open', { url: url });
      toast(S.mode === 'net' ? '本机解码桥已连接' : '脑电服务已连接');
      sendWS({
        type: 'game_hello',
        app: 'BCI Duel Arena',
        version: '1.0.0',
        players: [1, 2],
        actions: ['attack', 'charge', 'none'],
        freqs: freqMap(),
        net: S.mode === 'net',
        mode: S.mode,
        player: localPlayerId()
      });
      sendWS({ type: 'diag_request' });
      if (S.mode === 'net' && !S.netMatched && el.netOverlay &&
          !el.netOverlay.classList.contains('hidden')) {
        sendNetLobby();
      }
    };
    sock.onmessage = function (evt) {
      handleWSMessage(evt.data);
    };
    sock.onerror = function () {
      setWSStatus('error');
    };
    sock.onclose = function () {
      if (ws !== sock) return;
      ws = null;
      setWSStatus('error');
      logEvent('ws_close', { url: url });
      if (wsWanted) {
        wsRetryTimer = window.setTimeout(function () { connectWS(url); }, 3000);
      }
    };
  }

  function disconnectWS() {
    wsWanted = false;
    if (wsRetryTimer) { window.clearTimeout(wsRetryTimer); wsRetryTimer = 0; }
    if (ws) {
      try { ws.onclose = null; ws.close(); } catch (e) { /* ignore */ }
      ws = null;
    }
    setWSStatus('off');
    logEvent('ws_disconnect', {});
  }

  function handleWSMessage(raw) {
    var msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      sendWS({ type: 'pong', t: Date.now() });
      return;
    }
    if (msg.type === 'diag') {
      S.diag = msg;
      updateWSBadge();
      if (el.checkModal && !el.checkModal.classList.contains('hidden')) renderCheck();
      return;
    }

    if (msg.type === 'net_status') { handleNetStatus(msg); return; }
    if (msg.type === 'net_state') { applyNetSnapshot(msg); return; }
    if (S.mode === 'net' && S.netRole === 'guest') return;

    var isSelection = msg.type === 'selection' || msg.type === 'result' || (!msg.type && msg.action);
    if (!isSelection) return;

    var player = Number(msg.player);
    if (player !== 1 && player !== 2) return;

    // 单人脑电只认 P1；P2 是游戏内电脑，不接受桥里来的 P2 动作
    if (S.mode === 'ws' && player !== 1) {
      logEvent('ws_ignore_p2', { action: msg.action, reason: msg.reason || '' });
      return;
    }

    if (msg.round !== undefined && Number(msg.round) !== S.round) {
      logEvent('ws_drop_stale', { reason: 'round', got: msg.round, current: S.round });
      return;
    }
    if (msg.attempt !== undefined && Number(msg.attempt) !== S.attempt) {
      logEvent('ws_drop_stale', { reason: 'attempt', got: msg.attempt, current: S.attempt });
      return;
    }

    if (msg.accepted === false || msg.action === 'none' || msg.action === undefined) {
      submitNoAction(player, {
        source: 'eeg',
        confidence: msg.confidence,
        dataId: msg.dataId,
        reason: msg.reason
      });
      logEvent('state_none', {
        player: player, reason: msg.reason || '未识别到明确状态',
        round: S.round, attempt: S.attempt
      });
      return;
    }
    if (msg.action !== 'attack' && msg.action !== 'charge') {
      submitNoAction(player, { source: 'eeg', confidence: msg.confidence, dataId: msg.dataId });
      return;
    }
    submitSelection(player, msg.action, {
      source: msg.reason === 'keyboard' ? 'keyboard' : 'eeg',
      confidence: msg.confidence,
      dataId: msg.dataId
    });
  }

  function announceMode() {
    if (!ws || ws.readyState !== 1) return;
    sendWS({ type: 'game_mode', mode: S.mode, player: localPlayerId() });
  }

  function sendWS(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(Object.assign({ t: Date.now() }, obj)));
      return true;
    } catch (e) {
      return false;
    }
  }

  function setWSStatus(state) {
    wsStatus = state;
    updateWSBadge();
    updateWSStatusText();
    updateNetLobbyUI();
  }

  function updateWSBadge() {
    if (!el.connBadge) return;
    var isWs = S.mode === 'ws' || S.mode === 'net';
    el.connBadge.classList.toggle('on', isWs);
    var label = '未连接';
    var state = 'bad';
    if (wsStatus === 'open') {
      var lp = localPlayerId() || 1;
      var ps = S.diag && S.diag.players ? S.diag.players[String(lp)] : null;
      var sim = S.diag && S.diag.source === 'sim';
      var live = sim || (ps && ps.frames > 0 && ps.age !== null && ps.age < 3);
      if (live) {
        label = sim ? '模拟正常' : '脑电正常';
        state = 'ok';
      } else {
        label = '无脑电数据';
        state = 'warn';
        if (S.mode === 'net' && S.netRole === 'host') label = '主机 · 无数据';
        else if (S.mode === 'net' && S.netRole === 'guest') label = '加入方 · 无数据';
      }
    } else if (wsStatus === 'connecting') {
      label = '连接中';
      state = 'warn';
    }
    el.connBadge.classList.toggle('ok', state === 'ok');
    el.connBadge.classList.toggle('warn', state === 'warn');
    el.connBadge.querySelector('em').textContent = label;
    updateHint();
  }

  function updateWSStatusText() {
    if (!el.wsStatus) return;
    el.wsStatus.className = 'ws-status';
    if (wsStatus === 'open') {
      el.wsStatus.classList.add('ok');
      el.wsStatus.textContent = '已连接 · ' + cfg.wsUrl;
    } else if (wsStatus === 'connecting') {
      el.wsStatus.textContent = '正在连接…';
    } else if (wsStatus === 'error') {
      el.wsStatus.classList.add('err');
      el.wsStatus.textContent = '连接失败，3 秒后自动重试';
    } else {
      el.wsStatus.textContent = '未连接';
    }
  }

  function updateHint() {
    if (!el.hint) return;
    if (S.mode === 'keyboard') el.hint.textContent = '本机 P1 祝融 A 攻击 / D 蓄能 · P2 共工 J 攻击 / L 蓄能';
    else if (S.mode === 'ai') el.hint.textContent = '本机 P1 祝融 · A 攻击 / D 蓄能 · P2 电脑';
    else if (S.mode === 'demo') el.hint.textContent = '本机观战 · P1 祝融 vs P2 共工（自动）';
    else if (S.mode === 'net') {
      if (S.netRole === 'host') el.hint.textContent = '你是 P1 祝融（本机）· 联机中 · 仅主机可暂停';
      else if (S.netRole === 'guest') el.hint.textContent = '你是 P2 共工（本机）· J 攻击 / L 蓄能';
      else {
        var st0 = wsStatus === 'open' ? '已连接' : wsStatus === 'connecting' ? '连接中' : '未连接';
        el.hint.textContent = '联机 ' + st0 + ' · 房间内自动分配 P1/P2';
      }
    } else {
      var st = wsStatus === 'open' ? '已连接' : wsStatus === 'connecting' ? '连接中' : '未连接';
      el.hint.textContent = '脑电 ' + st + ' · 你是 P1 祝融 · A 攻击 / D 蓄能备用';
    }
  }

  /* =========================================================
     工具
     ========================================================= */
  function logEvent(type, data) {
    if (!S.log) return;
    var d = new Date();
    var pad = function (n, w) {
      var s = String(n);
      while (s.length < (w || 2)) s = '0' + s;
      return s;
    };
    var time = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
    var entry = { time: time, type: type, phase: S.phase, round: S.round, data: data || {} };
    S.log.events.push(entry);
    if (S.log.events.length > 2000) S.log.events.shift();
    try {
      console.info('[BCI]', type, data || {});
    } catch (e) { /* ignore */ }
  }

  function emit(name, detail) {
    try {
      window.dispatchEvent(new CustomEvent('bci:' + name, { detail: detail }));
    } catch (e) { /* ignore */ }
  }

  function toast(text, type) {
    if (toastTimer) window.clearTimeout(toastTimer);
    el.toast.textContent = text;
    el.toast.className = 'toast show' + (type === 'err' ? ' err' : '');
    toastTimer = window.setTimeout(function () {
      el.toast.classList.remove('show');
    }, 2600);
  }

  function showIntro() {
    el.intro.classList.remove('hidden');
    overlayOpen = true;
    S.phase = 'idle';
    el.app.dataset.phase = 'idle';
    setNetRoleClass();
    renderPhase();
    renderTimerIdle();
    renderHUD();
    updateWSBadge();
  }

  function hideOverlays() {
    el.intro.classList.add('hidden');
    el.result.classList.add('hidden');
    el.pauseOverlay.classList.add('hidden');
    if (el.netOverlay) el.netOverlay.classList.add('hidden');
  }

  /* =========================================================
     对外接口
     ========================================================= */
  window.BCIGame = {
    version: '1.0.0',
    config: cfg,
    getState: function () {
      return {
        phase: S.phase,
        paused: S.paused,
        round: S.round,
        attempt: S.attempt,
        hp: S.hp.slice(),
        energy: S.energy.slice(),
        tower: S.tower.slice(),
        tick: S.attempt,
        remainMs: Math.round(matchRemainMs()),
        pending: S.pending.map(function (p) { return p ? p.action : null; }),
        actions: S.actions.slice(),
        over: S.over,
        winner: S.winner,
        reason: S.reason,
        mode: S.mode,
        ws: wsStatus,
        net: {
          role: S.netRole,
          matched: S.netMatched,
          status: S.netStatus,
          room: S.netRoom,
          peer: S.netPeer
        }
      };
    },
    start: startMatch,
    pause: pauseGame,
    resume: resumeGame,
    restart: startMatch,
    home: returnHome,
    submit: function (player, action, opts) {
      return submitSelection(player, action, Object.assign({ source: 'api' }, opts || {}));
    },
    reject: function (player, reason, opts) {
      return submitNoAction(player, Object.assign({ source: 'api', reason: reason }, opts || {}));
    },
    connect: connectWS,
    disconnect: disconnectWS,
    openSettings: openSettings,
    openLog: openLog,
    exportLog: exportLog,
    netLobby: openNetLobby,
    netJoin: sendNetLobby,
    getLog: function () { return S.log; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}());
