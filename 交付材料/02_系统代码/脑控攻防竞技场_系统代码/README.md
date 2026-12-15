# 脑控攻防竞技场 · 系统代码包

基于脑电「放松 / 专注」状态识别的 1v1 实时对战游戏。系统由浏览器前端与 Python 解码桥两部分组成：
前端负责规则、渲染与交互，解码桥负责脑电接入、协议解析、频谱解码与出招判定，两者通过 WebSocket + JSON 通信。

---

## 1. 运行环境

| 项目 | 要求 | 实测环境 |
| --- | --- | --- |
| 操作系统 | Windows 10 / 11（Linux、macOS 亦可运行解码桥） | Windows 11 |
| Python | 3.10 及以上 | 3.13.9 |
| 浏览器 | Chrome / Edge（需支持 WebSocket 与 Canvas） | Chrome / Edge |
| 脑电设备 | 8 通道放大器 + MultiDevice 采集转发软件（仅真实脑电模式需要） | 8 通道，约 1000 Hz |
| 网络 | 联机模式需两台电脑处于同一局域网 | 千兆局域网 |

依赖库版本见 `requirements.txt`：

```
numpy==2.3.5
scipy==1.16.3
websockets==17.4
```

安装命令：

```bat
python -m pip install -r requirements.txt
```

> 如果提示“Python was not found”，说明 `python` 被 Microsoft Store 别名占用，请改用：
> `py -3 -m pip install -r requirements.txt`。
> 五个 `启动_*.bat` 已自动优先调用 `py -3`，其次才尝试 `python`，无需手动改脚本。

> 说明：`scipy` 缺失时解码器会自动退化为「加窗 FFT」估计功率谱，仍可运行，但频谱更粗糙。
> 前端为纯静态页面，不需要 Node.js 或任何构建步骤；`game/tests/rules.test.js` 可选，用于规则自测。

---

## 2. 目录结构

```
脑控攻防竞技场_系统代码/
├─ README.md                    本文件
├─ requirements.txt             Python 依赖及版本
├─ 启动_网页.bat                启动静态服务器并打开首页
├─ 启动_解码桥_演示合成.bat     无设备：合成脑电，验证完整链路
├─ 启动_解码桥_单人脑电.bat     单设备：P1 真实脑电
├─ 启动_解码桥_联机主机.bat     联机：主机（P1 · 祝融）
├─ 启动_解码桥_联机加入方.bat   联机：加入方（P2 · 共工）
├─ docs/
│  ├─ 单人模式脑电调试.md       单人链路的排查步骤
│  └─ 联机双人测试步骤.md       联机对战的联调步骤
└─ game/
   ├─ index.html                模式入口（自动演示 / 单人脑电 / 联机脑电对战）
   ├─ moba.html                 1v1 对局页面
   ├─ css/
   │  ├─ moba-mode.css          对局页样式
   │  ├─ moba.css               旧版页面样式
   │  └─ style.css              旧版页面样式
   ├─ js/
   │  ├─ moba.js                对局主逻辑：状态机、规则结算、渲染、联机、检查面板
   │  ├─ game.js                旧版页面主逻辑
   │  ├─ rules.js               规则引擎（纯函数，可单测）
   │  ├─ fx.js                  旧版页面 Canvas 特效
   │  └─ audio.js               旧版页面 Web Audio 音效
   ├─ tests/
   │  └─ rules.test.js          规则引擎单元测试（Node.js，可选）
   ├─ algo/
   │  ├─ bridge.py              解码桥入口：TCP/BDF/合成接入、WebSocket、联机、判定窗口
   │  ├─ sources.py             NFV2 解析、环形缓冲、TCP 服务端/客户端、BDF 回放、合成信号
   │  ├─ state.py               放松/专注解码器（Welch + 相对功率 + 个人基线）
   │  └─ ssvep.py               SSVEP 备用范式解码器（6 Hz / 15 Hz）
   └─ assets/                   战场图、角色立绘、技能图标
```

---

## 3. 快速开始（无设备也能跑通）

### 3.1 第一步：启动网页服务

双击 `启动_网页.bat`，或在命令行执行：

```bat
python -m http.server 8125 --directory game
```

浏览器访问 <http://127.0.0.1:8125/index.html>。

### 3.2 第二步：启动解码桥（合成脑电）

双击 `启动_解码桥_演示合成.bat`，等价命令：

```bat
python game\algo\bridge.py --source synth --ws-port 8765 --paradigm state
```

控制台出现 `[WS] 等待游戏连接 ws://127.0.0.1:8765` 即为就绪。

> 注意：合成信号会在「开始前检查」中被明确标红为“未通过（合成脑电，自检信号）”，
> 并新增“真实脑电接入”红色项；点击“继续开始”还会二次确认。这是为了避免把合成信号误当成真实脑电。
> 真实实验请改用 `--source tcp`。

### 3.3 第三步：在网页里开始

1. 首页选择「单人脑电」；
2. 点击「连接解码桥」，状态变为已连接；
3. 点击「开始前检查」：合成信号会显示“未通过（合成脑电，自检信号）”，这是预期行为，不是故障；
4. 点击「继续开始」，在确认框中选择“确定”，即可用合成信号演示完整闭环，每 3 秒自动切换放松 / 专注；
5. 要做真实实验时，改用 `--source tcp` 的桥，等“数据源”和“真实脑电接入”两项变绿、顶部显示“检查通过”后再开始。

> 只想看画面与规则时，首页选「自动演示」，双方由内置 AI 控制，不需要解码桥。
> 合成信号只用于验证链路，系统不会把它当成真实脑电通过检查。

---

## 4. 各场景启动方式

| 场景 | 命令 | 说明 |
| --- | --- | --- |
| 自动演示 | 无需命令 | 纯前端 AI 对战，用于展示 |
| 合成信号自检 | `python game\algo\bridge.py --source synth` | 8 通道合成脑电，8 秒切换一次状态 |
| 单人真实脑电 | `python game\algo\bridge.py --source tcp --port 9000` | MultiDevice 转发到本机 9000 |
| 指定枕区通道 | `… --p1-channels 6,7 --fs 1000` | 9 通道设备含耳电极时使用 |
| 回放 BDF 文件 | `python game\algo\bridge.py --source bdf --bdf "D:\record.bdf"` | 离线复现实验 |
| 联机 · 主机 | `… --source tcp --port 9000 --net host --room 1234` | 监听 9100，控制 P1 |
| 联机 · 加入方 | `… --source tcp --port 9000 --net guest --peer 192.168.1.20` | 连接主机 9100，控制 P2 |

启动顺序：**先解码桥 → 再 MultiDevice 开始转发 → 最后打开/刷新网页并连接**。
修改 Python 代码后必须重启解码桥进程，刷新网页不会重新加载 Python。

---

## 5. 关键函数说明

### 5.1 `game/algo/sources.py`

| 函数 / 类 | 作用 |
| --- | --- |
| `Ring.push(frames)` | 把 `(帧数, 通道数)` 数据写入环形缓冲，超出容量覆盖最旧数据 |
| `Ring.tail(n)` | 取最近 `n` 个采样，返回 `(通道, 采样)`，供解码使用 |
| `NFV2Parser.feed(chunk)` | 在字节流中同步 `0x55` 帧头、校验求和、拆包并输出采样帧 |
| `NFV2Parser._calibrate()` | 用前若干个包对 16/24/32 位与大小端组合做自相关打分，锁定编码方式 |
| `NFV2Parser._infer_channels(n)` | 由每包数值个数推断通道数 |
| `TCPServer` / `TCPClient` | 接收 MultiDevice 转发，或主动连接其转发端口 |
| `BDFTailer` | 按记录增量读取 BDF 文件，模拟实时流 |
| `SynthEEG` | 生成带 alpha 节律的合成脑电，用于无设备自检 |

### 5.2 `game/algo/state.py`

| 函数 / 类 | 作用 |
| --- | --- |
| `StateDecoder.decode(data, update=True)` | 输入 `(通道, 采样)`，输出动作、置信度、α/β/θ、基线、比值与拒识原因 |
| `StateDecoder._preprocess(x)` | 剔除坏道、去均值、按 6σ 稳健截断 |
| `_psd(x, fs)` | Welch 功率谱（无 SciPy 时退化为 Hann 窗 FFT） |
| `_band_power(f, p, lo, hi)` | 频带积分功率 |
| `StateSynthEEG` | 交替产生放松/专注脑电，线程按 chunk 推送 |

判决逻辑（`decode` 末尾）：设 `ratio = alpha_rel / baseline`，
`ratio ≥ relax_k(1.15)` → 蓄能；`ratio ≤ focus_k(0.85)` → 攻击；
否则再看绝对阈值 `alpha_rel ≥ 0.38` → 蓄能、`≤ 0.18` → 攻击；仍不满足则拒识（本回合不出招）。
个人基线取前 3 个「非专注」窗口中位数，之后每窗最多 2% 漂移，避免基线被专注状态拉低。

### 5.3 `game/algo/bridge.py`

| 函数 / 类 | 作用 |
| --- | --- |
| `PlayerSource.push(frames)` | 单被试数据入缓冲，通道数变化时自动重建，并在启动 2 s 后估计采样率 |
| `PlayerSource.stats()` | 输出帧数、采样率、RMS、峰值、数据年龄、丢包数，供「开始前检查」使用 |
| `Bridge.on_stimulus(msg)` | 收到游戏判定窗口，记录局号/序号，按 `windowMs` 延时解码 |
| `Bridge.finish_window(window)` | 取最近 2.3 s 数据解码，封装 `selection` / `net_action` 并回传 |
| `Bridge._decide(p, window)` | 调用解码器并把结果裁剪为攻击/蓄能/无动作 |
| `Bridge._diag_payload()` | 每秒推送诊断：桥版本、范式、数据源、各玩家帧数与信号统计 |
| `Bridge._net_host_loop()` / `_net_guest_loop()` | 联机 9100 端口的主机监听与加入方重连 |
| `build_args()` | 命令行参数（`--source`、`--net`、`--relax-k` 等） |

### 5.4 `game/js/moba.js`

| 函数 | 作用 |
| --- | --- |
| `startMatch()` / `endMatch()` | 开局重置与结算，结束 1.5 s 后显示结算面板 |
| `frame(ts)` | `requestAnimationFrame` 主循环，推进计时、单位、弹道与特效 |
| `applyEEG(player, action, conf)` | 把脑电动作注入对局：攻击扣 1 能量、蓄能 +1 能量（上限 5） |
| `sendBridge(msg)` / `bridgeConnect(url)` | 与解码桥的 WebSocket 通信与重连 |
| `runChecks()` | 开始前检查：桥连接、版本、数据源、帧数、幅度、实时解码 |
| `sendNetState()` / `applyNetState(msg)` | 联机主机广播与加入方镜像 |
| `dealDamage()` / `killUnit()` | 伤害结算、阵亡与复活、水晶被摧毁后结束对局 |

---

## 6. 通信协议（不可随意改动）

游戏 → 桥：`game_hello`、`game_mode`、`stimulus_on`、`stimulus_off`、`round_result`、
`match_end`、`diag_request`、`net_lobby`、`net_input`、`net_state`

桥 → 游戏：`selection {player, round, attempt, action, accepted, confidence, dataId}`、
`net_status`、`net_state`、`diag`

主机 ↔ 加入方（9100，按行 JSON）：`join`、`room_ok`、`room_err`、`net_action`、`net_state`、`ping`

---

## 7. 输入与输出

**输入**
- 真实设备：NFV2 帧（TCP 9000），8 通道，24 bit 有符号，约 1000 Hz；
- 离线：BDF 文件；自检：合成信号；
- 玩家操作：单人模式右键移动，动作全部来自脑电解码。

**输出**
- 浏览器：`selection` 驱动的攻击/蓄能、血条/能量/判定面板、开始前检查诊断；
- 控制台：每次判定的局号、动作、α、基线、比值、置信度与拒识原因；
- 文件：对局结束可导出 Markdown 报告与 JSON 日志（浏览器下载）。

---

## 8. 常见问题（详见《软件使用说明》）

| 现象 | 处理 |
| --- | --- |
| 页面显示「未连接」 | 确认桥已启动、端口 8765 未被占用，再点「连接 / 重连」 |
| 双击 bat 窗口一闪而过 | 机器上没有可用的 Python：安装时勾选 Add to PATH，或改用 `py -3` |
| 联机提示「当前解码桥是单人模式」 | 联机必须用 `启动_解码桥_联机主机.bat` / `启动_解码桥_联机加入方.bat`；只想单人玩请回首页选「单人脑电」 |
| 检查显示「未通过（合成脑电）」 | 当前是 `--source synth` 自检信号；真实实验改用 `--source tcp` |
| 幅度接近满量程、α 一直是 0 | 转发数据的位宽/字节序被识别错：新版会自动纠正，也可强制 `--eeg-width 3 --eeg-endian big`（或 `little` / `--eeg-width 2`） |
| 检查项「数据流」为红 | MultiDevice 未开始转发，或端口不是 9000 |
| 一直不出招 | 看检查面板的实时 α：可能处于中间区域，或信号削顶/能量过低 |
| 通道数不对 | 用 `--p1-channels` 指定枕区通道，或用 `--fs` 固定采样率 |
| 联机连不上 | 两台机同网段、主机防火墙放行 9100、房间号一致 |
| 改代码不生效 | 重启解码桥；网页刷新只重载前端 |

---

## 9. 已知限制

1. NFV2 解析假设「每包一帧、24 bit 大端、0x55 帧头 + 8 bit 求和校验」，更换设备需确认帧格式；
2. 采样率默认自动估计，启动瞬间的积压可能造成偏差，可用 `--fs` 指定；
3. 状态范式依赖枕区 alpha，电极位置、阻抗与个体差异会影响阈值，正式实验前应预试；
4. 联机依赖局域网，跨网段或公网需要额外的端口映射与安全配置。
