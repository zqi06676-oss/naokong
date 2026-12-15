# 脑控攻防竞技场 · BCI Arena

一个用脑电（BCI）操控的 1v1 实时对战小游戏：屏幕上是祝融与共工两名英雄，玩家通过**专注 / 放松**两种脑状态出招，用鼠标移动和锁定目标，推掉对方防御塔后摧毁水晶塔获胜。

在线体验：<https://zqi06676-oss.github.io/naokong/>

---

## 在线体验

| 入口 | 说明 |
| --- | --- |
| [主页](https://zqi06676-oss.github.io/naokong/) | 项目介绍 + 三种模式入口 |
| [自动演示](https://zqi06676-oss.github.io/naokong/moba.html?mode=demo&autostart=1) | 双方 AI 对战，不需要任何设备 |
| [单人脑电](https://zqi06676-oss.github.io/naokong/moba.html?mode=ws) | 需要本机运行解码桥 |
| [联机对战](https://zqi06676-oss.github.io/naokong/moba.html?mode=net) | 两台机器各跑一个解码桥 |

> 线上页面是 https，浏览器会拦截 `ws://127.0.0.1:8765`，所以**真实脑电对局请在本地运行**（见下文「本地运行」）。线上可以玩「自动演示」或查看界面。

---

## 玩法

- 地图为单线路，双方各有 1 座防御塔 + 1 座水晶塔。
- **防御塔没拆之前，水晶塔受保护**，打不动。
- 英雄阵亡 7 秒后在泉水复活；**生命值只有在己方泉水范围内才会回复**，脱战不会自动回血。
- 「专注」= 3 秒攻击窗口，出手消耗 1 点能量；「放松」= 蓄能，能量 +1（初始 3 点，上限 5 点）。
- 蓄能状态下的下一击有伤害加成。
- 单人模式下敌方英雄由 AI 操作，会追杀、推塔、残血回城。

## 操作

| 操作 | 方式 |
| --- | --- |
| 移动 | 鼠标左键 / 右键点击地面 |
| 锁定目标 | 鼠标悬停到敌方英雄、防御塔、水晶塔身上（出现红色锁定环） |
| 攻击 | **必须锁定目标 + 脑电识别到「专注」**，才会在射程内出手 |
| 蓄能 | 脑电识别到「放松」 |
| 靠近目标 | 直接点击敌方单位，或锁定后靠专注自动贴近 |
| 键盘兜底 | `空格` = 攻击，`C` = 蓄能（联机时同样会发给主机执行） |

联机模式下主机的 P1（祝融）与加入方的 P2（共工）操作方式完全一致，加入方的鼠标移动/锁定会转发给主机执行，双方脑海电信号各自采集。

---

## 本地运行

### 环境

```bash
python -m pip install -r 交付材料/02_系统代码/脑控攻防竞技场_系统代码/requirements.txt
```

主要依赖：`numpy`、`scipy`、`websockets`。

### 启动网页

```bash
python -m http.server 8125 --directory game
```

浏览器打开 <http://127.0.0.1:8125/moba.html>。

### 单人脑电

```bash
# 1) 解码桥：从 MultiDevice 的 TCP 转发端口取数据
python bridge.py --source tcp --port 9000 --paradigm state

# 2) MultiDevice 里把数据转发到 127.0.0.1:9000
# 3) 页面上点「连接解码桥」，再点「开始」
```

桥的 WebSocket 默认在 `ws://127.0.0.1:8765`，页面左侧会显示连接状态、实时采样率与「放松 / 专注」判定。

### 联机双人对战

```bash
# 主机（A 机）
python bridge.py --source tcp --port 9000 --net host --room 2333 --peer-port 9100

# 加入方（B 机），--peer 填主机 IP
python bridge.py --source tcp --port 9000 --net guest --peer 192.168.1.20 --room 2333 --peer-port 9100
```

两台机器各自打开页面并选择「联机脑电对战」，进入同一房间号即匹配成功。主机负责战斗判定，加入方画面为主机同步的镜像状态。

---

## 脑电解码

- 采样后按 3 秒一个窗口做判定，取 alpha 相对功率与开局静息态基线的比值：
  - 高于基线的 77.5%（`relax_k=0.85`、`focus_k=0.70` 的中点）判为**放松**，否则判为**专注**；
  - 两个占比谁高判谁，不会出现「都不出招」。
- 开局先静息采 10 秒定死基线（`StateDecoder.REST_SECONDS`），整局不漂移。
- 页面的检查面板会显示数据流、量程、信号幅度、静息态基线与判定明细，方便排查电极接触问题。

## 目录结构

```
game/                    前端 + 解码桥
  index.html             模式选择菜单
  moba.html / js/moba.js 1v1 对战主程序
  js/game.js             早期单人页面
  algo/bridge.py         脑电解码桥（WebSocket + 联机转发）
  algo/state.py          放松 / 专注判定
  algo/sources.py        数据源（TCP / BDF / 合成）
  algo/ssvep.py          SSVEP 备用范式
交付材料/                 报告、代码打包、演示材料
site/index.html           GitHub Pages 落地页
单人模式脑电调试文档.md     单人链路排查手册
联机双人测试步骤.md         联机对战操作步骤
```

## 说明

- 仓库不包含原始脑电数据（`MyBDF.BDF` 约 101 MB，超过 GitHub 单文件上限）。
- 页面与解码桥的版本号在 `game/moba.html` 的 `?v=` 和 `bridge.py` 的 `BRIDGE_VERSION`，升级代码后请两边都重启/强刷。
