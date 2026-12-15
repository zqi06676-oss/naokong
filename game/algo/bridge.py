# -*- coding: utf-8 -*-
"""
脑控攻防竞技场 · 脑电算法桥

把 MultiDevice 转发出来的脑电（或 BDF 文件 / 合成信号）解码成出招，并通过
WebSocket 按游戏协议回传给 index.html。

默认范式为「放松 / 专注」（思维控制）：
  放松 → 蓄能，专注 → 攻击，未识别 → 本次不出招。
每 3 秒由游戏发来一个判定窗口；SSVEP 仅作为备用范式保留。

常用启动方式（在 game/algo 目录下）：
  python bridge.py --source sim                                  # 无设备，双方模拟，先把对局跑起来
  python bridge.py --source synth --paradigm state               # 合成放松/专注脑电，验证解码链路
  python bridge.py --source tcp --port 9000                      # 单人脑电：P1 真实脑电，P2 由游戏电脑控制
  python bridge.py --source tcp --port 9000 --p2-sim             # 可选：桥内也模拟 P2（默认不模拟）
  python bridge.py --source tcp --port 9000 --split              # 8 通道对半，P1=0-3  P2=4-7
  python bridge.py --source tcp --p1-port 9000 --p2-port 9001    # 两台设备各接一个转发端口
  python bridge.py --source bdf --bdf "D:\\record.bdf" --split   # 实时读 MultiDevice 录制的 BDF
  python bridge.py --paradigm ssvep                              # 切回注视频率的备用范式

联机（两台电脑各接一顶脑电帽）：
  # 主机（P1·祝融）：本机脑电 9000，游戏 8765，额外监听联机端口 9100
  python bridge.py --source tcp --port 9000 --net host
  # 加入方（P2·共工）：本机脑电 9000，游戏 8766（同机双开才需要改），连到主机 9100
  python bridge.py --source tcp --port 9000 --net guest --peer 192.168.1.20

协议（游戏 -> 桥）：game_hello / stimulus_on / stimulus_off / round_result / match_end
                    net_lobby / net_input（加入方键盘）/ net_state（主机状态广播）
协议（桥 -> 游戏）：selection {player, round, attempt, action, accepted, confidence, dataId}
                    net_status {state, player, room, peerName, detail}
                    net_state（加入方收到的主机镜像）
协议（主机 <-> 加入方，JSON 行）：join / room_ok / room_err / net_action / net_state / ping
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import sys
import time

import numpy as np

try:
    from websockets.asyncio.server import serve
except Exception as exc:  # pragma: no cover
    print("缺少 websockets，请先执行: python -m pip install websockets")
    raise

import sources
from ssvep import SSVEPDecoder
from state import StateDecoder, StateSynthEEG

# 默认范式：放松/专注（思维控制）。SSVEP 保留为备用，用 --paradigm ssvep 切换。
FREQS = (6.0, 15.0)
ACTION_BY_FREQ = {6.0: "attack", 15.0: "charge"}
# 代码版本，启动和诊断面板都会显示；用来确认“跑的是不是最新代码”
BRIDGE_VERSION = "2026-12-15-h"


def parse_channels(text):
    if not text:
        return None
    out = []
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            out.extend(range(int(a), int(b) + 1))
        else:
            out.append(int(part))
    return out or None


class PlayerSource:
    """单个被试的数据缓冲 + 解码器。"""

    def __init__(self, player, fs, channels=None, threshold=0.32, margin=0.08,
                 min_snr=1.2, paradigm="state", relax_k=None, focus_k=None,
                 abs_relax=None, abs_focus=None):
        self.player = player
        self.fs = float(fs) if fs and fs > 0 else 0.0
        self.channels = channels
        self.paradigm = paradigm
        self.ring = None
        self.frames = 0
        self.last_ts = 0.0
        self.drops = 0
        self.resets = 0
        self.last_drop = ""
        self.shape = None
        self._auto_t0 = None
        self.rest_frames0 = 0
        if paradigm == "ssvep":
            self.decoder = SSVEPDecoder(
                freqs=FREQS,
                fs=self.fs if self.fs > 0 else 2000.0,
                threshold=threshold,
                margin=margin,
                min_snr=min_snr,
            )
        else:
            self.decoder = StateDecoder(
                fs=self.fs if self.fs > 0 else 2000.0,
                relax_k=0.85 if relax_k is None else relax_k,
                focus_k=0.70 if focus_k is None else focus_k,
                abs_relax=abs_relax,
                abs_focus=abs_focus,
            )

    def push(self, frames, _ts=None):
        arr = np.asarray(frames, dtype=np.float32)
        if arr.ndim == 1:
            arr = arr.reshape(1, -1)
        if self.channels is not None:
            try:
                arr = arr[:, self.channels]
            except IndexError:
                self.drops += 1
                self.last_drop = "通道索引越界（指定 %d 个通道，实际 %d）" % (
                    len(self.channels), arr.shape[1])
                return
        if arr.shape[1] == 0:
            self.drops += 1
            self.last_drop = "空帧"
            return
        if self.ring is None or (self.channels is None and arr.shape[1] != self.ring.n_ch):
            # 通道数变化（例如设备从 8 通道换成 9 通道）时重建缓冲，而不是永久丢弃
            cap = int(5000 * 20)
            self.ring = sources.Ring(arr.shape[1], cap)
            self.resets += 1
            if self.resets <= 3:
                print("[P%d] 缓冲通道数 = %d（重建第 %d 次）"
                      % (self.player, arr.shape[1], self.resets))
        self.ring.push(arr)
        self.frames += arr.shape[0]
        self.shape = (int(arr.shape[0]), int(arr.shape[1]))
        self.last_ts = time.monotonic()

        if self.fs <= 0:
            now = time.monotonic()
            if self._auto_t0 is None:
                self._auto_t0 = now
            dt = now - self._auto_t0
            if dt >= 2.0 and self.frames > 200:
                est = self.frames / dt
                est = float(max(100, min(5000, int(round(est / 10.0) * 10))))
                # 采样率对齐到常见档位，抵消丢包/突发造成的 1% 误差
                for rate in (250.0, 500.0, 1000.0, 2000.0, 4000.0):
                    if abs(rate - est) / rate < 0.06:
                        est = rate
                        break
                self.fs = est
                self.decoder.set_fs(est)
                print("[P%d] 自动估计采样率 ≈ %.0f Hz（%d 帧 / %.1fs）"
                      % (self.player, est, self.frames, dt))

    def tail(self, seconds):
        if self.ring is None:
            return None
        fs = self.fs if self.fs > 0 else 2000.0
        n = int(fs * seconds)
        return self.ring.tail(n)

    # 基线：开场静息态采集 10 秒后固定，全程不再变化
    def begin_rest(self):
        """新一局开始：清空基线，从当前帧数起重新采静息态。"""
        self.rest_frames0 = int(self.frames)
        self.decoder.reset_baseline()

    def rest_state(self):
        fs = self.fs if self.fs > 0 else 2000.0
        need = float(getattr(self.decoder, "rest_seconds", 10.0))
        got = max(0.0, (self.frames - self.rest_frames0) / fs)
        return need, min(need, got)

    def data_seconds(self):
        if self.ring is None:
            return 0.0
        fs = self.fs if self.fs > 0 else 2000.0
        return self.ring.available / fs

    def stats(self):
        """给游戏端“开始前检查”用的实时状态。"""
        x = self.tail(0.5)
        if x is not None and x.size:
            x64 = x.astype(np.float64)
            # 与旧版一致：直接看原始绝对值（含设备自带直流），不做去偏置
            rms = float(np.sqrt(np.mean(x64 ** 2)))
            peak = float(np.max(np.abs(x64)))
            finite = bool(np.all(np.isfinite(x64)))
            ch = int(self.ring.n_ch) if self.ring is not None else 0
        else:
            rms = peak = 0.0
            finite = True
            ch = 0
        now = time.monotonic()
        fs = self.fs if self.fs > 0 else 2000.0
        rest = float(getattr(self.decoder, "rest_seconds", 10.0))
        rest_done = max(0.0, (self.frames - self.rest_frames0) / fs) if fs else 0.0
        return {
            "frames": int(self.frames),
            "fs": round(float(self.fs), 1),
            "dataSeconds": round(self.data_seconds(), 2),
            "channels": ch,
            "rms": round(rms, 3),
            "peak": round(peak, 3),
            "finite": finite,
            "base": (round(float(self.decoder.baseline), 4)
                     if getattr(self.decoder, "baseline", None) else None),
            "baseReady": not self.decoder.needs_baseline,
            "restSeconds": round(rest, 1),
            "restProgress": round(min(rest, rest_done), 1),
            "age": round(now - self.last_ts, 2) if self.last_ts else None,
            "drops": int(self.drops),
            "resets": int(self.resets),
            "lastDrop": self.last_drop,
            "shape": list(self.shape) if self.shape else None,
        }


class Bridge:
    def __init__(self, args):
        self.args = args
        self.ws = None
        self.window = None
        self.task = None
        self.players = {1: PlayerSource(1, args.fs, parse_channels(args.p1_channels),
                                        args.threshold, args.margin, args.min_snr,
                                        args.paradigm, args.relax_k, args.focus_k,
                                        args.abs_relax, args.abs_focus),
                        2: PlayerSource(2, args.fs, parse_channels(args.p2_channels),
                                        args.threshold, args.margin, args.min_snr,
                                        args.paradigm, args.relax_k, args.focus_k,
                                        args.abs_relax, args.abs_focus)}
        self.synth = {}
        self.tcp = []
        self.bdf = None
        self._loop = None
        self.last_result = {1: None, 2: None}
        self._first_frame_logged = False
        self._live = {}
        self._live_t = 0.0
        # 页面告诉桥自己是哪种模式、控制哪个玩家，用于决定本机脑电喂给谁
        self.game_mode = ""
        self.game_player = 0

        # ---------------- 联机状态 ----------------
        self.net_mode = getattr(args, "net", "none")
        self.room = str(getattr(args, "room", "") or "")
        self.name = str(getattr(args, "name", "") or (self.room and "主机") or "")
        self.peer_name = ""
        self.net_matched = False
        self.pending_peer = None      # 主机：已连入、尚未匹配的加入方
        self.peer_reader = None
        self.peer_writer = None
        self.last_net_state = None    # 主机：最近一次状态快照，供重连恢复

    # ---------------- 联机辅助 ----------------
    def _local_players(self):
        """本机负责解码的玩家：普通模式两位都解，联机时只解自己这一位。

        页面处于非联机模式（双人键盘/单人键盘/演示/单人脑电）时，即使桥是按联机角色
        启动的，也按本机 P1 解码，避免“数据有、却没人解”的空转。
        """
        if self.game_mode and self.game_mode != "net":
            return [1]
        if self.net_mode == "host":
            return [1]
        if self.net_mode == "guest":
            return [2]
        return [1, 2]

    async def _send_game(self, msg):
        if self.ws is None:
            return False
        try:
            await self.ws.send(json.dumps(msg, ensure_ascii=False))
            return True
        except Exception:
            return False

    async def _peer_send(self, msg):
        writer = self.peer_writer
        if writer is None:
            return False
        try:
            writer.write((json.dumps(msg, ensure_ascii=False) + "\n").encode("utf-8"))
            await writer.drain()
            return True
        except Exception:
            return False

    # ---------------- 诊断 ----------------
    def _live_scores(self):
        """最近 3 秒的实时解码（2 秒缓存），用来判断信号到底有没有被识别。"""
        now = time.monotonic()
        if self._live and now - self._live_t < 2.0:
            return self._live
        self._live_t = now
        out = {}
        for p in self._local_players():
            ps = self.players[p]
            data = ps.tail(3.0)
            if data is None or data.shape[1] < 256:
                out[str(p)] = None
                continue
            try:
                res = ps.decoder.decode(data, update=False) if ps.paradigm == "state" \
                    else ps.decoder.decode(data)
                if ps.paradigm == "state":
                    out[str(p)] = {
                        "paradigm": "state",
                        "best": res.get("action"),
                        "action": res.get("action"),
                        "accepted": bool(res.get("accepted")),
                        "reason": res.get("reason"),
                        "alpha": res.get("alpha"),
                        "beta": res.get("beta"),
                        "baseline": res.get("baseline"),
                        "ratio": res.get("ratio"),
                        "focus": res.get("focus"),
                        "relax": res.get("relax"),
                        "peak": res.get("peak"),
                        "rms": res.get("rms"),
                        "fs": res.get("fs"),
                        "channels": res.get("channels"),
                        "samples": res.get("samples"),
                    }
                else:
                    out[str(p)] = {
                        "paradigm": "ssvep",
                        "best": res.get("freq"),
                        "accepted": bool(res.get("accepted")),
                        "reason": res.get("reason"),
                        "rho": {str(k): round(float(v), 3) for k, v in (res.get("rho") or {}).items()},
                        "snr": {str(k): round(float(v), 2) for k, v in (res.get("snr") or {}).items()},
                        "fs": res.get("fs"),
                        "channels": res.get("channels"),
                        "samples": res.get("samples"),
                    }
            except Exception as exc:
                out[str(p)] = {"error": repr(exc)}
        self._live = out
        return out

    def _diag_payload(self):
        tcp = []
        for srv in self.tcp:
            if hasattr(srv, "summary"):
                tcp.append(srv.summary())
                continue
            parser = getattr(srv, "parser", None)
            tcp.append({
                "name": srv.name,
                "port": int(srv.port),
                "clients": int(getattr(srv, "_conns", 0)),
                "rate": round(float(getattr(srv, "rate", 0.0)), 1),
                "packets": int(getattr(parser, "packets", 0)) if parser else 0,
                "bad": int(getattr(parser, "bad", 0)) if parser else 0,
                "unknown": dict(getattr(parser, "unknown_types", {}) or {}) if parser else {},
                "channels": int(getattr(parser, "n_ch", 0) or 0) if parser else 0,
                "frames": int(getattr(parser, "frames", 0)) if parser else 0,
                "delivered": 0,
                "cbErrors": 0,
                "lastError": "",
                "lastShape": None,
            })
        win = None
        if self.window:
            win = {
                "round": self.window.get("round"),
                "attempt": self.window.get("attempt"),
                "windowMs": self.window.get("window_ms"),
                "done": bool(self.window.get("done")),
            }
        return {
            "type": "diag",
            "ts": round(time.time(), 3),
            "source": self.args.source,
            "version": BRIDGE_VERSION,
            "paradigm": self.args.paradigm,
            "net": self.net_mode,
            "gameMode": self.game_mode,
            "gamePlayer": self.game_player,
            "streamPlayer": self._stream_target(),
            "room": self.room,
            "matched": bool(self.net_matched),
            "peer": self.peer_writer is not None,
            "freqs": list(FREQS),
            "threshold": self.args.threshold,
            "margin": self.args.margin,
            "minSnr": self.args.min_snr,
            "tcp": tcp,
            "players": {"1": self.players[1].stats(), "2": self.players[2].stats()},
            "decode": self.last_result,
            "live": self._live_scores(),
            "window": win,
        }

    def _status_line(self):
        """控制台 5 秒一次的一行体检，方便直接截图排障。"""
        parts = []
        for srv in self.tcp:
            if hasattr(srv, "summary"):
                s = srv.summary()
                parts.append("%d: 客户端%d 包%d 坏%d 解析%d帧 送%d 通道%s%s"
                             % (s["port"], s["clients"], s["packets"], s["bad"],
                                s["frames"], s["delivered"], s["channels"] or "?",
                                (" 回调异常%d(%s)" % (s["cbErrors"], s["lastError"]))
                                if s["cbErrors"] else ""))
        for p in self._local_players():
            st = self.players[p].stats()
            parts.append("P%d %s帧 年龄%s RMS%s%s"
                         % (p, st["frames"],
                            "无" if st["age"] is None else "%.1fs" % st["age"],
                            st["rms"], (" 丢弃%d" % st["drops"]) if st["drops"] else ""))
        return "[状态] " + " | ".join(parts)

    def _rest_local(self, quiet=False):
        """开局静息态采集：凑够 10 秒新数据就把基线固定下来。"""
        for p in self._local_players():
            ps = self.players[p]
            if not ps.decoder.needs_baseline:
                continue
            need, got = ps.rest_state()
            if got < need:
                continue
            data = ps.tail(need)
            if data is None or data.shape[1] < 16:
                continue
            v = ps.decoder.calibrate(data)
            if v is None:
                continue
            print("[P%d] 静息态基线已固定：alpha 相对功率 %.3f（用了 %.0f 秒静息数据，全程不再变化）"
                  % (p, v, need))

    def _reset_rest(self):
        for p in self._local_players():
            self.players[p].begin_rest()

    async def _diag_loop(self):
        tick = 0
        while True:
            await asyncio.sleep(1.0)
            tick += 1
            self._rest_local()
            if self.ws is not None:
                await self._send_game(self._diag_payload())
            if self.tcp and tick % 5 == 0:
                print(self._status_line())

    # ---------------- 数据源 ----------------
    def setup_sources(self):
        a = self.args
        if a.source == "sim":
            print("模式：模拟（双方随机出招，用于界面联调）")
            return

        if a.source == "synth":
            fs = a.fs if a.fs > 0 else 1000.0
            for p in (1, 2):
                ps = self.players[p]
                ps.fs = fs
                ps.decoder.set_fs(fs)
                if a.paradigm == "state":
                    gen = StateSynthEEG(fs=fs, n_ch=8, seed=p * 7)
                else:
                    gen = sources.SynthEEG(fs=fs, n_ch=8, seed=p * 7)
                gen.start(ps.push)
                self.synth[p] = gen
            if a.paradigm == "state":
                print("模式：合成状态脑电 %.0f Hz / 8 通道（放松/专注每 8 秒切换）" % fs)
            else:
                print("模式：合成脑电 %.0f Hz / 8 通道（先验证算法链路）" % fs)
            return

        if a.source == "bdf":
            if not a.bdf:
                raise SystemExit("--source bdf 需要 --bdf 指定文件路径")
            self.bdf = sources.BDFTailer(a.bdf, self._on_single_stream)
            self.bdf.start()
            for p in (1, 2):
                self.players[p].fs = self.bdf.fs
                self.players[p].decoder.set_fs(self.bdf.fs)
            self._wire_single(self.bdf.n_ch)
            return

        if a.source == "tcp":
            def make(port, cb, name):
                if a.tcp_client:
                    return sources.TCPClient(a.eeg_host, port, cb, name=name)
                return sources.TCPServer(port, cb, host=a.eeg_host, name=name,
                                         width=a.eeg_width, endian=a.eeg_endian)

            ports = []
            for part in str(a.port or "").replace(" ", "").split(","):
                if part:
                    ports.append(int(part))
            for port in ports:
                srv = make(port, self._on_single_stream, "EEG")
                srv.start()
                self.tcp.append(srv)
            if ports and not any(20000 <= p <= 30000 for p in ports):
                print("提示：助教建议转发端口取 20000-30000 之间；只要 MultiDevice 的目标端口和这里一致就行")
            if a.p1_port:
                srv = make(a.p1_port, self._on_stream(1), "P1")
                srv.start()
                self.tcp.append(srv)
            if a.p2_port:
                srv = make(a.p2_port, self._on_stream(2), "P2")
                srv.start()
                self.tcp.append(srv)
            if not self.tcp:
                raise SystemExit("--source tcp 需要 --port / --p1-port / --p2-port 之一")
            if ports and not a.split and not a.p2_port and not a.p2_sim and self.net_mode == "none":
                print("提示：单端口默认只解 P1；P2 由游戏内电脑控制（要桥模拟 P2 加 --p2-sim）")
            return

        raise SystemExit("未知 --source %s" % a.source)

    def _wire_single(self, n_ch):
        """单路数据流的通道分配。"""
        a = self.args
        if self.net_mode == "guest":
            if self.players[2].channels is None:
                self.players[2].channels = list(range(n_ch))
            print("通道分配：P2（本机加入方）= 0-%d" % (n_ch - 1))
            return
        if self.net_mode == "host":
            if self.players[1].channels is None:
                self.players[1].channels = list(range(n_ch))
            print("通道分配：P1（本机主机）= 0-%d" % (n_ch - 1))
            return
        if a.split and n_ch >= 2:
            half = n_ch // 2
            self.players[1].channels = list(range(0, half))
            self.players[2].channels = list(range(half, n_ch))
            print("通道分配：P1 = 0-%d，P2 = %d-%d" % (half - 1, half, n_ch - 1))
        else:
            self.players[1].channels = list(range(n_ch))
            print("通道分配：P1 = 0-%d，P2 %s" % (n_ch - 1, "桥内模拟" if self.args.p2_sim else "由游戏电脑控制"))

    def _stream_target(self):
        """本机这一路脑电应该喂给哪个玩家。

        以“页面当前模式”为准：非联机模式（双人键盘/单人键盘/演示/单人脑电）固定喂 P1，
        联机模式才按页面身份或桥的 --net 角色分配。这样即使桥是按加入方启动的，
        在本机用“单人脑电”调试时也能看到 P1 的数据。
        """
        if self.game_mode and self.game_mode != "net":
            return 1
        if self.game_player in (1, 2):
            return int(self.game_player)
        return 2 if self.net_mode == "guest" else 1

    def _on_single_stream(self, frames, ts):
        target = self._stream_target()
        if not self._first_frame_logged:
            self._first_frame_logged = True
            print("[EEG] 首帧 shape=%s → 主送 P%d（页面模式 %s / 桥角色 %s）"
                  % (frames.shape, target, self.game_mode or "未知", self.net_mode))
        if self.players[1].ring is None and self.args.split and self.args.source in ("tcp", "bdf"):
            self._wire_single(frames.shape[1])
        self.players[1].push(frames, ts)
        # 同一路数据也喂 P2：非分通道模式下两边拿到一样的信号（解码仍只解自己那一位），
        # 分通道模式由 push 里的通道切片各取一半。这样任何页面/角色组合下都不会空白。
        self.players[2].push(frames, ts)

    def _on_stream(self, player):
        def cb(frames, ts):
            self.players[player].push(frames, ts)
        return cb

    def _warmup(self):
        """预热 scipy/numpy 的首次调用开销，保证第一回合也能按时判决。"""
        t0 = time.monotonic()
        for p in (1, 2):
            fs = self.players[p].decoder.fs
            x = np.random.randn(8, int(fs * 4)).astype(np.float32)
            if self.args.paradigm == "state":
                self.players[p].decoder.decode(x, update=False)
            else:
                self.players[p].decoder.decode(x)
        print("[算法] 预热完成 %.2fs" % (time.monotonic() - t0))

    # ---------------- WebSocket ----------------
    async def handler(self, ws):
        self.ws = ws
        print("[WS] 游戏已连接")
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                await self.on_message(msg)
        except Exception:
            pass
        finally:
            if self.ws is ws:
                self.ws = None
            print("[WS] 游戏断开")

    async def on_message(self, msg):
        t = msg.get("type")
        if t == "game_hello":
            self.game_mode = str(msg.get("mode") or "")
            try:
                self.game_player = int(msg.get("player") or 0)
            except Exception:
                self.game_player = 0
            print("[WS] game_hello  freqs=%s  net=%s  页面模式=%s 玩家=%s"
                  % (msg.get("freqs"), self.net_mode, self.game_mode or "未知",
                     self.game_player or "待定"))
            self._reset_rest()
            await self._send_game(self._diag_payload())
        elif t == "game_mode":
            self.game_mode = str(msg.get("mode") or "")
            try:
                self.game_player = int(msg.get("player") or 0)
            except Exception:
                self.game_player = 0
            self._first_frame_logged = False
            self._reset_rest()
            print("[WS] 页面模式 = %s，本机数据 → P%d（重新采 10 秒静息态基线）"
                  % (self.game_mode or "未知", self._stream_target()))
        elif t == "diag_request":
            await self._send_game(self._diag_payload())
            # 页面刷新/重连后补发联机身份，避免一直显示“未分配”
            if self.net_mode == "host":
                await self._send_game({"type": "net_status",
                                       "state": "matched" if self.net_matched else "waiting",
                                       "player": 1, "room": self.room,
                                       "peerName": self.peer_name})
            elif self.net_mode == "guest":
                await self._send_game({"type": "net_status",
                                       "state": "matched" if self.net_matched else "waiting",
                                       "player": 2, "room": self.room,
                                       "peerName": self.peer_name})
        elif t == "stimulus_on":
            await self.on_stimulus(msg)
        elif t == "stimulus_off":
            if self.window and not self.window["done"]:
                await self.finish_window(self.window, early=True)
        elif t == "round_result":
            print("[判定 %s] HP=%s EN=%s 出招=%s"
                  % (msg.get("attempt"), msg.get("hp"), msg.get("energy"), msg.get("actions")))
        elif t == "match_end":
            print("[对局结束] winner=%s reason=%s hp=%s"
                  % (msg.get("winner"), msg.get("reason"), msg.get("hp")))
        elif t == "net_lobby":
            await self.on_net_lobby(msg)
        elif t == "net_state":
            self.last_net_state = msg
            if self.net_mode == "host":
                await self._peer_send(msg)
        elif t == "net_input":
            if self.net_mode == "guest":
                await self.forward_local_input(msg)

    async def on_stimulus(self, msg):
        if self.task:
            self.task.cancel()
            self.task = None
        if self.window:
            self.window["done"] = True
        window = {
            "round": msg.get("round"),
            "attempt": msg.get("attempt"),
            "window_ms": float(msg.get("windowMs") or 3000),
            "freqs": msg.get("freqs") or {"attack": 6, "charge": 15},
            "done": False,
            "sent": [],
            "t_on": time.monotonic(),
        }
        self.window = window
        print("  stimulus_on R%s A%s window=%.0fms"
              % (window["round"], window["attempt"], window["window_ms"]))
        if self.args.source == "synth" and self.args.paradigm == "ssvep":
            for p in (1, 2):
                action = random.choice(["attack", "charge"])
                window.setdefault("intended", {})[p] = action
                self.synth[p].set_target(self._freq_of(window, action))
        delay = max(0.5, window["window_ms"] / 1000.0 - 0.65)
        self.task = asyncio.create_task(self._delayed(window, delay))

    async def _delayed(self, window, delay):
        try:
            await asyncio.sleep(delay)
        except asyncio.CancelledError:
            return
        if self.window is not window or window["done"]:
            return
        await self.finish_window(window)

    async def finish_window(self, window, early=False):
        if window["done"]:
            return
        window["done"] = True
        use_s = max(1.2, min(window["window_ms"] / 1000.0 - 0.7, 4.4))
        players = self._local_players()
        results = {}
        for p in players:
            results[p] = self._decide(p, window, use_s)
            r = results[p]
            self.last_result[p] = {
                "round": window.get("round"),
                "attempt": window.get("attempt"),
                "paradigm": self.args.paradigm,
                "action": r.get("action"),
                "accepted": bool(r.get("accepted")),
                "confidence": round(float(r.get("confidence") or 0.0), 3),
                "reason": r.get("reason"),
                "snr": round(float(r.get("snr_best") or 0.0), 2),
                "rho": {str(k): round(float(v), 3) for k, v in (r.get("rho") or {}).items()},
                "snrAll": {str(k): round(float(v), 2) for k, v in (r.get("snr") or {}).items()},
                "state": r.get("state"),
                "samples": r.get("samples"),
                "fs": r.get("fs"),
                "ts": round(time.time(), 3),
            }

        if early:
            print("  （窗口提前关闭，用已有数据判决）")

        if self.game_mode and self.game_mode != "net":
            # 页面是非联机模式：本机解码结果直接注入本机游戏
            for p in players:
                res = results[p]
                payload = self._selection_payload(p, window, res, "selection")
                if self.ws is not None:
                    try:
                        await self.ws.send(json.dumps(payload, ensure_ascii=False))
                    except Exception as exc:
                        print("    P%d 发送失败: %r" % (p, exc))
                else:
                    print("    P%d 未连接游戏，丢弃" % p)
        elif self.net_mode == "guest":
            # 加入方只解 P2，把结果发给主机，由主机注入游戏
            for p in players:
                res = results[p]
                payload = self._selection_payload(p, window, res, "net_action")
                if not await self._peer_send(payload):
                    print("    P%d 未连接主机，丢弃" % p)
        else:
            # 主机（或普通模式）把本机负责的玩家注入本机游戏
            for p in players:
                res = results[p]
                payload = self._selection_payload(p, window, res, "selection")
                if self.ws is not None:
                    try:
                        await self.ws.send(json.dumps(payload, ensure_ascii=False))
                    except Exception as exc:
                        print("    P%d 发送失败: %r" % (p, exc))
                else:
                    print("    P%d 未连接游戏，丢弃" % p)

        for p in players:
            r = results[p]
            if self.args.paradigm == "state":
                st = r.get("state") or {}
                print("[R%s A%s] +%.2fs P%d %-6s α=%.3f/基线%.3f 专注%3.0f%% 放松%3.0f%%"
                      % (window["round"], window["attempt"], time.monotonic() - window["t_on"],
                         p, r["action"] if r["accepted"] else "reject",
                         float(st.get("alpha") or 0.0), float(st.get("baseline") or 0.0),
                         float(st.get("focus") or 0.0), float(st.get("relax") or 0.0)))
            else:
                print("[R%s A%s] +%.2fs P%d %-6s ρ=%.2f SNR=%5.1f"
                      % (window["round"], window["attempt"], time.monotonic() - window["t_on"],
                         p, r["action"] if r["accepted"] else "reject",
                         r["confidence"], r.get("snr_best", 0.0)))
            if not r["accepted"] and r.get("reason"):
                print("    P%d: %s" % (p, r["reason"]))
        if self.args.source == "synth" and self.args.paradigm == "ssvep":
            for p in players:
                want = window.get("intended", {}).get(p)
                got = results[p]["action"] if results[p]["accepted"] else None
                print("    合成校验 P%d：意图=%s 解码=%s %s" % (p, want, got, "OK" if want == got else "XX"))

    def _selection_payload(self, player, window, res, msg_type):
        return {
            "type": msg_type,
            "player": player,
            "round": window["round"],
            "attempt": window["attempt"],
            "action": res["action"] if res["accepted"] else "none",
            "accepted": bool(res["accepted"]),
            "confidence": round(float(res["confidence"]), 3),
            "reason": res["reason"],
            "dataId": "%d-%s-%s-%d" % (player, window["round"], window["attempt"],
                                       int(time.time() * 1000)),
        }

    # ---------------- 判决 ----------------
    def _decide(self, p, window, use_s):
        a = self.args
        # 1) 纯模拟
        if a.source == "sim":
            return self._sim_result()

        ps = self.players[p]
        # 2) 只有显式 --p2-sim 才模拟 P2；默认绝不给 P2 补随机动作
        if p == 2 and a.source == "tcp" and self.net_mode == "none" and a.p2_sim:
            return self._sim_result()
        if ps.tail(0.1) is None:
            if a.fallback and a.paradigm != "state":
                return self._sim_result(note="无脑电数据，已回退模拟")
            return self._reject("无脑电数据（状态范式不补随机动作）")

        seconds_have = ps.data_seconds()
        if seconds_have < 0.9:
            if a.fallback and a.paradigm != "state":
                return self._sim_result(note="数据不足，已回退模拟")
            return self._reject("脑电数据不足（%.1fs），本次不出招" % seconds_have)

        data = ps.tail(use_s)
        if data is None or data.shape[1] < 64:
            return self._reject("无有效数据")

        # 基线未建立：本窗口内凑够 10 秒静息数据就先定基线
        self._rest_local()
        if ps.decoder.needs_baseline:
            need, got = ps.rest_state()
            return self._reject("静息态采集中（%.1f/%.0f 秒），先闭眼放松不要动" % (got, need))

        res = ps.decoder.decode(data)

        if self.args.paradigm == "state":
            state = {
                "alpha": res.get("alpha"),
                "beta": res.get("beta"),
                "theta": res.get("theta"),
                "baseline": res.get("baseline"),
                "ratio": res.get("ratio"),
                "focus": res.get("focus"),
                "relax": res.get("relax"),
                "peak": res.get("peak"),
                "rms": res.get("rms"),
            }
            if not res["accepted"] or not res.get("action"):
                r = self._reject(res["reason"], res["confidence"])
                r.update({"state": state, "samples": res.get("samples"),
                          "fs": res.get("fs"), "channels": res.get("channels")})
                return r
            return {
                "accepted": True,
                "action": res["action"],
                "confidence": res["confidence"],
                "snr_best": 0.0,
                "reason": res["reason"],
                "state": state,
                "samples": res.get("samples"),
                "fs": res.get("fs"),
                "channels": res.get("channels"),
            }

        if not res["accepted"]:
            r = self._reject(res["reason"], res["confidence"])
            r.update({"rho": res.get("rho") or {}, "snr": res.get("snr") or {},
                      "samples": res.get("samples"), "fs": res.get("fs"),
                      "channels": res.get("channels")})
            return r

        freq = res["freq"]
        action = self._action_of(window, freq)
        if action is None:
            return self._reject("频率 %.1fHz 无对应招式" % freq, res["confidence"])
        snr_best = res["snr"].get(freq, 0.0)
        return {
            "accepted": True,
            "action": action,
            "confidence": res["confidence"],
            "snr_best": snr_best,
            "reason": "ok",
            "rho": res["rho"],
            "snr": res["snr"],
            "samples": res.get("samples"),
            "fs": res.get("fs"),
        }

    def _sim_result(self, note=None):
        action = random.choices(["attack", "charge"], weights=[6, 4])[0]
        if random.random() < self.args.sim_reject:
            return self._reject(note or "模拟：识别不确定", 0.0)
        if note:
            print("    " + note)
        return {
            "accepted": True,
            "action": action,
            "confidence": random.uniform(0.72, 0.95),
            "snr_best": 0.0,
            "reason": "sim",
        }

    @staticmethod
    def _reject(reason, conf=0.0):
        return {"accepted": False, "action": None, "confidence": conf,
                "snr_best": 0.0, "reason": reason}

    def _freq_of(self, window, action):
        default = {"attack": 6.0, "charge": 15.0}.get(action, FREQS[0])
        return float(window["freqs"].get(action, default))

    def _action_of(self, window, freq):
        best, best_d = None, 1e9
        for name, f in window["freqs"].items():
            d = abs(float(f) - float(freq))
            if d < best_d:
                best, best_d = name, d
        return best if best_d <= 1.0 else None

    # ---------------- 联机：房间与消息 ----------------
    async def on_net_lobby(self, msg):
        self.room = str(msg.get("room") or self.room or "")
        self.name = str(msg.get("name") or self.name or "")
        if self.net_mode == "host":
            print("[NET] 主机房间：%s（%s）" % (self.room, self.name))
            if self.net_matched and self.peer_writer is not None:
                # 主机重新进入大厅：把已有匹配结果补发给游戏
                await self._send_game({"type": "net_status", "state": "matched", "player": 1,
                                       "room": self.room, "peerName": self.peer_name})
                await self._peer_send({"type": "room_ok", "player": 2,
                                       "room": self.room, "hostName": self.name})
                if self.last_net_state:
                    await self._peer_send(self.last_net_state)
            else:
                await self._send_game({"type": "net_status", "state": "waiting",
                                       "player": 1, "room": self.room, "peerName": self.peer_name})
                await self._try_match_host()
        elif self.net_mode == "guest":
            print("[NET] 请求加入房间：%s（%s）" % (self.room, self.name))
            if self.peer_writer is not None:
                await self._peer_send({"type": "join", "room": self.room, "name": self.name})
                await self._send_game({"type": "net_status", "state": "waiting",
                                       "player": 2, "room": self.room})
            else:
                await self._send_game({"type": "net_status", "state": "waiting", "player": 2,
                                       "room": self.room, "detail": "正在连接主机…"})
        else:
            await self._send_game({"type": "net_status", "state": "error", "player": 0,
                                   "detail": "当前解码桥是单人模式：请关掉后改用「启动_解码桥_联机主机.bat」"
                                             "或「启动_解码桥_联机加入方.bat」重启；只想单人玩请回到首页选「单人脑电」"})

    async def forward_local_input(self, msg):
        """加入方：把本机鼠标操作（移动 / 锁定）和键盘兜底动作转给主机。"""
        action = msg.get("action")
        if action in ("move", "lock"):
            payload = {"type": "net_input", "action": action}
            for k in ("x", "y", "targetId"):
                if msg.get(k) is not None:
                    payload[k] = msg.get(k)
            if not await self._peer_send(payload):
                print("[NET] 本机鼠标操作未送出：主机未连接")
            return
        if action not in ("attack", "charge"):
            return
        window = self.window or {}
        payload = {
            "type": "net_action",
            "action": action,
            "accepted": True,
            "confidence": None,
            "reason": "keyboard",
            "dataId": "local-%d" % int(time.time() * 1000),
        }
        r = window.get("round", msg.get("round"))
        a = window.get("attempt", msg.get("attempt"))
        if r is not None:
            payload["round"] = r
        if a is not None:
            payload["attempt"] = a
        if not await self._peer_send(payload):
            print("[NET] 本机输入未送出：主机未连接")

    async def _inject_peer_input(self, msg):
        """主机：把加入方的鼠标操作（移动 / 锁定）注入本机游戏。"""
        action = msg.get("action")
        if action not in ("move", "lock"):
            return
        payload = {"type": "peer_input", "player": 2, "action": action}
        for k in ("x", "y", "targetId"):
            if msg.get(k) is not None:
                payload[k] = msg.get(k)
        await self._send_game(payload)

    async def _inject_peer_action(self, msg):
        """主机：把对手的动作注入本机游戏（player=2）。"""
        action = msg.get("action")
        accepted = bool(msg.get("accepted", True)) and action in ("attack", "charge")
        payload = {
            "type": "selection",
            "player": 2,
            "action": action if accepted else "none",
            "accepted": accepted,
            "confidence": msg.get("confidence"),
            "reason": msg.get("reason") or "peer",
            "dataId": msg.get("dataId") or ("peer-%d" % int(time.time() * 1000)),
        }
        if msg.get("round") is not None:
            payload["round"] = msg.get("round")
        if msg.get("attempt") is not None:
            payload["attempt"] = msg.get("attempt")
        await self._send_game(payload)
        print("[NET] 对手出招 R%s A%s → %s"
              % (payload.get("round"), payload.get("attempt"), payload["action"]))

    async def _try_match_host(self):
        peer = self.pending_peer
        if not peer or peer["matched"] or not peer["room"]:
            return
        if not self.room:
            return  # 等主机游戏创建房间后再匹配
        if peer["room"] != self.room:
            try:
                peer["writer"].write(
                    (json.dumps({"type": "room_err",
                                 "reason": "房间号不匹配（主机房间 %s）" % self.room},
                                ensure_ascii=False) + "\n").encode("utf-8"))
                await peer["writer"].drain()
            except Exception:
                pass
            return
        peer["matched"] = True
        self.pending_peer = None
        self.peer_writer = peer["writer"]
        self.peer_name = peer["name"]
        self.net_matched = True
        print("[NET] 对手已加入：%s（房间 %s）" % (peer["name"], self.room))
        await self._peer_send({"type": "room_ok", "player": 2,
                               "room": self.room, "hostName": self.name})
        await self._send_game({"type": "net_status", "state": "matched", "player": 1,
                               "room": self.room, "peerName": peer["name"]})
        if self.last_net_state:
            await self._peer_send(self.last_net_state)

    # ---------------- 联机：主机监听 ----------------
    async def _net_host_loop(self):
        port = self.args.peer_port
        server = await asyncio.start_server(self._net_host_client, "0.0.0.0", port)
        print("[NET] 联机主机监听 0.0.0.0:%d ，加入方用 --peer 主机IP:%d 连入" % (port, port))
        async with server:
            await server.serve_forever()

    async def _net_host_client(self, reader, writer):
        if self.peer_writer is not None:
            try:
                writer.write((json.dumps({"type": "room_err", "reason": "主机已有对手在线"},
                                         ensure_ascii=False) + "\n").encode("utf-8"))
                await writer.drain()
            except Exception:
                pass
            try:
                writer.close()
            except Exception:
                pass
            return
        peer = {"reader": reader, "writer": writer, "room": None, "name": "", "matched": False}
        self.pending_peer = peer
        print("[NET] 加入方已连接，等待 join…")
        try:
            while True:
                line = await reader.readline()
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                t = msg.get("type")
                if t == "join":
                    peer["room"] = str(msg.get("room") or "")
                    peer["name"] = str(msg.get("name") or "")
                    self.pending_peer = peer
                    if peer["matched"] and peer["room"] == self.room:
                        # 已在房间内，加入方刷新了大厅：重发匹配结果与当前快照
                        await self._peer_send({"type": "room_ok", "player": 2,
                                               "room": self.room, "hostName": self.name})
                        await self._send_game({"type": "net_status", "state": "matched",
                                               "player": 1, "room": self.room,
                                               "peerName": peer["name"]})
                        if self.last_net_state:
                            await self._peer_send(self.last_net_state)
                    elif peer["matched"]:
                        await self._peer_send({"type": "room_err",
                                               "reason": "房间号不匹配（主机房间 %s）" % self.room})
                    else:
                        await self._try_match_host()
                elif t == "net_action":
                    if peer["matched"]:
                        await self._inject_peer_action(msg)
                elif t == "net_input":
                    if peer["matched"]:
                        await self._inject_peer_input(msg)
                elif t == "ping":
                    try:
                        writer.write((json.dumps({"type": "pong"}) + "\n").encode("utf-8"))
                        await writer.drain()
                    except Exception:
                        pass
        except Exception:
            pass
        finally:
            was = peer["matched"]
            if self.pending_peer is peer:
                self.pending_peer = None
            if self.peer_writer is writer:
                self.peer_writer = None
            peer["matched"] = False
            self.net_matched = False
            try:
                writer.close()
            except Exception:
                pass
            if was:
                print("[NET] 对手已断开")
                await self._send_game({"type": "net_status", "state": "peer_lost",
                                       "player": 1, "detail": "对手已断开连接"})

    # ---------------- 联机：加入方连接 ----------------
    async def _net_guest_loop(self):
        a = self.args
        if not a.peer:
            raise SystemExit("--net guest 需要 --peer 指定主机 IP")
        while True:
            try:
                reader, writer = await asyncio.open_connection(a.peer, a.peer_port)
            except Exception as exc:
                print("[NET] 连接主机 %s:%d 失败：%r，3 秒后重试" % (a.peer, a.peer_port, exc))
                await asyncio.sleep(3)
                continue
            self.peer_reader, self.peer_writer = reader, writer
            print("[NET] 已连接主机 %s:%d" % (a.peer, a.peer_port))
            if self.room:
                await self._peer_send({"type": "join", "room": self.room, "name": self.name})
            try:
                while True:
                    line = await reader.readline()
                    if not line:
                        break
                    try:
                        msg = json.loads(line)
                    except Exception:
                        continue
                    await self._on_peer_message(msg)
            except Exception:
                pass
            self.peer_writer = None
            self.net_matched = False
            self.last_net_state = None
            print("[NET] 与主机断开，3 秒后重连")
            await self._send_game({"type": "net_status", "state": "peer_lost",
                                   "player": 2, "detail": "与主机断开，正在重连"})
            try:
                writer.close()
            except Exception:
                pass
            await asyncio.sleep(3)

    async def _on_peer_message(self, msg):
        t = msg.get("type")
        if t == "room_ok":
            self.net_matched = True
            self.room = str(msg.get("room") or self.room)
            self.peer_name = str(msg.get("hostName") or "主机")
            print("[NET] 已加入主机房间 %s（对手：%s）" % (self.room, self.peer_name))
            await self._send_game({"type": "net_status", "state": "matched", "player": 2,
                                   "room": self.room, "peerName": self.peer_name})
        elif t == "room_err":
            reason = msg.get("reason") or "房间号不匹配"
            print("[NET] 加入失败：%s" % reason)
            await self._send_game({"type": "net_status", "state": "error",
                                   "player": 2, "detail": reason})
        elif t == "net_state":
            await self._send_game(msg)
        elif t == "pong":
            pass

    # ---------------- 主循环 ----------------
    async def run(self):
        a = self.args
        print("[版本] 解码桥 %s（重启后才会加载新代码）" % BRIDGE_VERSION)
        self.setup_sources()
        self._warmup()
        if self.net_mode != "none":
            print("[NET] 联机角色：%s%s"
                  % ({"host": "主机（P1·祝融）", "guest": "加入方（P2·共工）"}.get(self.net_mode, self.net_mode),
                     ("，目标主机 " + a.peer + ":" + str(a.peer_port)) if self.net_mode == "guest" else
                     ("，联机端口 " + str(a.peer_port))))
        async with serve(self.handler, a.ws_host, a.ws_port, max_size=4 * 1024 * 1024):
            print("[WS] 等待游戏连接 ws://%s:%d （浏览器选“单人脑电/联机脑电对战”或 URL 加 ?mode=ws|net）"
                  % (a.ws_host, a.ws_port))
            if self.net_mode == "host":
                asyncio.create_task(self._net_host_loop())
            elif self.net_mode == "guest":
                asyncio.create_task(self._net_guest_loop())
            asyncio.create_task(self._diag_loop())
            print("按 Ctrl+C 退出")
            await asyncio.Future()


def build_args(argv=None):
    ap = argparse.ArgumentParser(description="脑控攻防竞技场 · 放松/专注解码桥")
    ap.add_argument("--source", choices=["sim", "tcp", "bdf", "synth"], default="sim")
    ap.add_argument("--paradigm", choices=["state", "ssvep"], default="state",
                    help="state=放松/专注（默认）；ssvep=注视频率（备用）")
    ap.add_argument("--fs", type=float, default=0.0, help="采样率；tcp 下 0=自动估计")
    ap.add_argument("--port", type=str, default="", help="单路 TCP 转发端口，如 9000；也支持逗号列表 9000,21000")
    ap.add_argument("--eeg-host", default="127.0.0.1", help="TCP 地址；--tcp-client 时是 MultiDevice 所在 IP")
    ap.add_argument("--tcp-client", action="store_true",
                    help="作为客户端连接 MultiDevice 的转发端口（Trainer 也是这么连的）")
    ap.add_argument("--p1-port", type=int, default=0)
    ap.add_argument("--p2-port", type=int, default=0)
    ap.add_argument("--split", action="store_true", help="单路 8 通道对半：P1 前 4，P2 后 4")
    ap.add_argument("--p1-channels", default="", help='P1 使用的通道，如 "0-3"')
    ap.add_argument("--p2-channels", default="", help='P2 使用的通道，如 "4-7"')
    ap.add_argument("--eeg-width", type=int, choices=[2, 3, 4], default=None,
                    help="强制每个采样值的字节数：2=16bit，3=24bit，4=32bit 浮点；默认自动识别")
    ap.add_argument("--eeg-endian", choices=["big", "little"], default=None,
                    help="强制字节序；默认自动识别")
    ap.add_argument("--p2-sim", action="store_true", help="P2 用模拟（单设备测试时）")
    ap.add_argument("--bdf", default="", help="BDF 文件路径（--source bdf）")
    ap.add_argument("--ws-host", default="127.0.0.1")
    ap.add_argument("--ws-port", type=int, default=8765)
    ap.add_argument("--net", choices=["none", "auto", "host", "guest"], default="none",
                    help="联机角色：host=主机(P1)、guest=加入方(P2)、auto=有 --peer 就是加入方")
    ap.add_argument("--room", default="", help="房间号（也可以由游戏里填写）")
    ap.add_argument("--peer", default="", help="主机 IP（--net guest 时必填）")
    ap.add_argument("--peer-port", type=int, default=9100, help="联机端口，主机监听/加入方连接")
    ap.add_argument("--name", default="", help="本机昵称（也可以由游戏里填写）")
    ap.add_argument("--threshold", type=float, default=0.32)
    ap.add_argument("--margin", type=float, default=0.08)
    ap.add_argument("--min-snr", type=float, default=1.2)
    ap.add_argument("--relax-k", type=float, default=0.85,
                    help="state 范式：alpha 达到个人基线的多少倍就判放松（默认 0.85，即比静息态略低也算放松）")
    ap.add_argument("--focus-k", type=float, default=0.70,
                    help="state 范式：alpha 低于个人基线的多少倍判专注（默认 0.70）")
    ap.add_argument("--abs-relax", type=float, default=None,
                    help="state 范式绝对兜底：alpha 相对功率高于该值判放松（默认 0.28）")
    ap.add_argument("--abs-focus", type=float, default=None,
                    help="state 范式绝对兜底：alpha 相对功率低于该值判专注（默认 0.18）")
    ap.add_argument("--sim-reject", type=float, default=0.04, help="模拟模式随机拒识比例")
    ap.add_argument("--no-fallback", dest="fallback", action="store_false",
                    help="没有脑电数据时不要自动回退模拟")
    ap.set_defaults(fallback=True)
    args = ap.parse_args(argv)
    if args.net == "auto":
        args.net = "guest" if args.peer else "host"
    return args


def main():
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except Exception:
        pass
    args = build_args()
    random.seed(time.time_ns() & 0xFFFFFFFF)
    bridge = Bridge(args)
    try:
        asyncio.run(bridge.run())
    except KeyboardInterrupt:
        print("\n已退出")
    except OSError as exc:
        print("启动失败：%s" % exc)
        if getattr(exc, "winerror", None) == 10048:
            print("端口被占用，请换一个 --ws-port 或关掉占用程序")
        sys.exit(1)


if __name__ == "__main__":
    main()
