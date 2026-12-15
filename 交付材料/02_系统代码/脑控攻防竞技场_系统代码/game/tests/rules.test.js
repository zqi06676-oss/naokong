const assert = require('assert');
const R = require('../js/rules.js');

function st(hp, energy, tower) {
  return {
    hp: hp.slice(),
    energy: energy.slice(),
    tower: (tower || [0, 0]).slice()
  };
}

function check(actions, state, expect) {
  const r = R.resolve(state, actions);
  for (const key of Object.keys(expect)) {
    assert.deepStrictEqual(r[key], expect[key], `${actions.join(' vs ')} -> ${key}`);
  }
  return r;
}

// ---- 攻击 / 蓄能 / 未出招 组合 ----
check(['attack', 'attack'], st([3, 3], [1, 1]), {
  attackValid: [true, true], damage: [1, 1], hp: [2, 2], energy: [0, 0], over: false
});
check(['attack', 'charge'], st([3, 3], [1, 1]), {
  attackValid: [true, false], damage: [0, 1], hp: [3, 2], energy: [0, 2]
});
check(['charge', 'attack'], st([3, 3], [1, 1]), {
  damage: [1, 0], hp: [2, 3], energy: [2, 0]
});
check(['charge', 'charge'], st([3, 3], [1, 1]), {
  damage: [0, 0], hp: [3, 3], energy: [2, 2]
});

// ---- 未识别 / 未出招：不攻击、不加能量 ----
check(['none', 'none'], st([3, 3], [1, 1]), {
  attackValid: [false, false], damage: [0, 0], hp: [3, 3], energy: [1, 1]
});
check(['none', 'attack'], st([3, 3], [0, 1]), {
  attackValid: [false, true], damage: [1, 0], hp: [2, 3], energy: [0, 0]
});
check(['none', 'charge'], st([3, 3], [1, 0]), {
  damage: [0, 0], hp: [3, 3], energy: [1, 1]
});

// ---- 无能量时攻击无效，不扣能量 ----
check(['attack', 'charge'], st([3, 3], [0, 0]), {
  attackValid: [false, false], damage: [0, 0], hp: [3, 3], energy: [0, 1]
});
check(['attack', 'attack'], st([3, 3], [0, 0]), {
  attackValid: [false, false], damage: [0, 0], hp: [3, 3], energy: [0, 0]
});

// ---- 能量无上限 ----
check(['charge', 'charge'], st([3, 3], [2, 3]), {
  energy: [3, 4]
});

// ---- 初始能量为 1 ----
check(['attack', 'attack'], st([3, 3], [R.RULES.START_ENERGY, R.RULES.START_ENERGY]), {
  attackValid: [true, true], damage: [1, 1], energy: [0, 0]
});

// ---- 同时死亡 = 平局 ----
check(['attack', 'attack'], st([1, 1], [1, 1]), {
  hp: [0, 0], over: true, winner: 0, reason: 'double-ko'
});

// ---- 单方死亡，提前结束 ----
check(['attack', 'charge'], st([3, 1], [1, 1]), {
  hp: [3, 0], over: true, winner: 1, reason: 'ko'
});
check(['charge', 'attack'], st([1, 3], [1, 1]), {
  hp: [0, 3], over: true, winner: 2, reason: 'ko'
});

// ---- 时间到由游戏层判定，resolve 本身不因次数结束 ----
check(['none', 'none'], st([2, 2], [1, 1]), {
  hp: [2, 2], over: false, winner: null, reason: null
});

// ---- 防御塔：先打塔，塔倒后才打英雄 ----
var towerState = { hp: [15, 15], energy: [1, 1], tower: [5, 5] };
var tw = check(['attack', 'attack'], towerState, {
  damage: [0, 0],
  towerDamage: [1, 1],
  tower: [4, 4],
  hp: [15, 15],
  over: false
});
assert.deepStrictEqual(tw.energy, [0, 0], 'tower hit costs energy');

check(['attack', 'charge'], { hp: [15, 15], energy: [1, 1], tower: [5, 5] }, {
  damage: [0, 0],
  towerDamage: [0, 1],
  tower: [5, 4],
  hp: [15, 15]
});

// 敌方塔已经倒下，攻击直接打英雄
check(['attack', 'charge'], { hp: [15, 15], energy: [1, 1], tower: [5, 0] }, {
  damage: [0, 1],
  towerDamage: [0, 0],
  tower: [5, 0],
  hp: [15, 14]
});

// 自己一侧的塔倒下不影响攻击敌方塔
check(['attack', 'charge'], { hp: [15, 15], energy: [1, 1], tower: [0, 5] }, {
  damage: [0, 0],
  towerDamage: [0, 1],
  tower: [0, 4],
  hp: [15, 15]
});

// 塔被打到 0 不会直接结束对局
check(['attack', 'charge'], { hp: [15, 15], energy: [1, 1], tower: [5, 1] }, {
  tower: [5, 0],
  hp: [15, 15],
  over: false
});

console.log('rules: all assertions passed');
