/* =========================================================
   脑控攻防竞技场 · 规则引擎
   纯函数，无 DOM 依赖；浏览器挂到 window.BCIRules，
   Node 下可直接 require 用于自测。

   规则：只有攻击 / 蓄能两种出招。
   - 专注信号 → 攻击（需要 1 点能量）
   - 放松信号 → 蓄能（能量 +1）
   - 未识别   → 本 tick 不出招
   - 攻击优先打敌方防御塔，塔倒后才打英雄
   ========================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BCIRules = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var RULES = Object.freeze({
    MAX_HP: 15,
    START_HP: 15,
    MAX_TOWER_HP: 5,
    START_TOWER_HP: 5,
    START_ENERGY: 1,
    TICK_MS: 3000,      // 每 3 秒判定一次
    DECIDE_MS: 2600,    // 每次判定在 tick 内第 2.6 秒结算
    MATCH_MS: 60000     // 一局 60 秒
  });

  var ACTIONS = Object.freeze(['attack', 'charge', 'none']);
  var ACTION_NAMES = Object.freeze({ attack: '攻击', charge: '蓄能', none: '未出招' });

  function createState() {
    return {
      hp: [RULES.START_HP, RULES.START_HP],
      energy: [RULES.START_ENERGY, RULES.START_ENERGY],
      tower: [RULES.START_TOWER_HP, RULES.START_TOWER_HP]
    };
  }

  function isAttackValid(energy) {
    return energy >= 1;
  }

  /**
   * 结算一次判定。所有判断基于出招前状态，双方同时结算。
   * @param {{hp:number[], energy:number[]}} state
   * @param {[string,string]} actions 玩家1、玩家2的动作
   */
  function resolve(state, actions) {
    if (!Array.isArray(actions) || actions.length !== 2) {
      throw new Error('actions must be an array of two actions');
    }
    actions.forEach(function (a) {
      if (ACTIONS.indexOf(a) === -1) throw new Error('unknown action: ' + a);
    });

    var preHP = state.hp.slice();
    var preEnergy = state.energy.slice();
    var preTower = (state.tower && state.tower.length === 2
      ? state.tower
      : [RULES.START_TOWER_HP, RULES.START_TOWER_HP]).slice();

    // 攻击是否成立只取决于出招前能量
    var attackValid = [
      actions[0] === 'attack' && preEnergy[0] >= 1,
      actions[1] === 'attack' && preEnergy[1] >= 1
    ];

    // 先推塔再打英雄。damage 表示英雄受伤，towerDamage 表示防御塔受伤。
    var damage = [0, 0];
    var towerDamage = [0, 0];
    for (var i = 0; i < 2; i++) {
      if (!attackValid[i]) continue;
      var target = 1 - i;
      if (preTower[target] > 0) towerDamage[target] = 1;
      else damage[target] = 1;
    }

    // 能量变化：有效攻击 -1；蓄能 +1（无上限）；未出招不变
    var energy = preEnergy.slice();
    for (var k = 0; k < 2; k++) {
      if (actions[k] === 'attack') {
        if (attackValid[k]) energy[k] -= 1;
      } else if (actions[k] === 'charge') {
        energy[k] += 1;
      }
    }

    var hp = [
      Math.max(0, preHP[0] - damage[0]),
      Math.max(0, preHP[1] - damage[1])
    ];
    var tower = [
      Math.max(0, preTower[0] - towerDamage[0]),
      Math.max(0, preTower[1] - towerDamage[1])
    ];

    var over = false;
    var winner = null; // 0 = 平局，1 = 玩家1，2 = 玩家2
    var reason = null; // 'ko' | 'double-ko'

    if (hp[0] <= 0 && hp[1] <= 0) {
      over = true;
      winner = 0;
      reason = 'double-ko';
    } else if (hp[0] <= 0) {
      over = true;
      winner = 2;
      reason = 'ko';
    } else if (hp[1] <= 0) {
      over = true;
      winner = 1;
      reason = 'ko';
    }

    return {
      preHP: preHP,
      preEnergy: preEnergy,
      preTower: preTower,
      attackValid: attackValid,
      damage: damage,
      towerDamage: towerDamage,
      hp: hp,
      energy: energy,
      tower: tower,
      over: over,
      winner: winner,
      reason: reason
    };
  }

  function actionName(action) {
    return ACTION_NAMES[action] || action;
  }

  return {
    RULES: RULES,
    ACTIONS: ACTIONS,
    ACTION_NAMES: ACTION_NAMES,
    createState: createState,
    resolve: resolve,
    isAttackValid: isAttackValid,
    actionName: actionName
  };
}));
