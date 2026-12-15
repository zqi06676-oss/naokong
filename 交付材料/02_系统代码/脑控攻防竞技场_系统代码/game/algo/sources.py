# -*- coding: utf-8 -*-
"""
数据源：
  - Ring        环形缓冲（多通道，按秒裁剪）
  - NFV2Parser  MultiDevice 转发出的 NFV2 数据包解析（0x55 帧头 + 8ch×24bit）
  - TCPServer   监听 MultiDevice 的 TCP 转发
  - BDFTailer   实时读取 MultiDevice 录制的 BDF 文件
  - SynthEEG    合成脑电（算法联调，不需要设备）

NFV2 包格式（逆向自 MultiDevice.exe）：
  [0]=0x55 帧头  [1]=序号(0-255)  [2]=类型(1=脑电波形)  [3]=载荷长度
  [4 .. 4+len-1]=载荷（每通道 3 字节，大端 24 位有符号）
  [4+len]=校验和（对前 len+4 字节求和取低 8 位）
"""

from __future__ import annotations

import os
import socket
import threading
import time
import traceback

import numpy as np

SYNC = 0x55
LEN_MAX = 255
COMMON_CH = (7, 8, 9, 16, 32)


class Ring:
    def __init__(self, n_ch, capacity):
        self.n_ch = int(n_ch)
        self.capacity = int(max(capacity, 1024))
        self.buf = np.zeros((self.n_ch, self.capacity), dtype=np.float32)
        self.w = 0
        self.n = 0
        self.lock = threading.Lock()

    def push(self, frames):
        """frames: (m, n_ch)"""
        if frames is None or len(frames) == 0:
            return
        frames = np.asarray(frames, dtype=np.float32)
        if frames.ndim == 1:
            frames = frames.reshape(1, -1)
        if frames.shape[1] != self.n_ch:
            return
        m = frames.shape[0]
        with self.lock:
            if m >= self.capacity:
                self.buf[:] = frames[-self.capacity:].T
                self.w = 0
                self.n = self.capacity
                return
            end = self.w + m
            if end <= self.capacity:
                self.buf[:, self.w:end] = frames.T
            else:
                k = self.capacity - self.w
                self.buf[:, self.w:] = frames[:k].T
                self.buf[:, : end - self.capacity] = frames[k:].T
            self.w = end % self.capacity
            self.n = min(self.capacity, self.n + m)

    @property
    def available(self):
        return self.n

    def tail(self, n):
        n = int(min(n, self.n))
        if n <= 0:
            return np.zeros((self.n_ch, 0), dtype=np.float32)
        with self.lock:
            start = (self.w - n) % self.capacity
            if start + n <= self.capacity:
                return self.buf[:, start:start + n].copy()
            k = self.capacity - start
            return np.concatenate(
                [self.buf[:, start:], self.buf[:, : n - k]], axis=1
            )


class NFV2Parser:
    def __init__(self, n_ch=None, width=None, endian=None):
        self.buf = bytearray()
        self.packets = 0
        self.frames = 0
        self.bad = 0
        self.unknown_types = {}
        # 通道数按实际载荷自动判定（8 通道设备 / 9 通道设备都兼容），
        # 判定后保持锁定，避免同一路数据被解析成不同宽度导致上层丢弃。
        self.n_ch = int(n_ch) if n_ch else None
        self.auto_ch = n_ch is None
        self.hist = {}
        self.last_n = 0
        self.last_shape = (0, 0)
        self.mismatch = 0
        self.last_len = 0
        self.lens = []
        self.types = {}
        self.short_payload = 0
        self.decode_errors = 0
        self._seen_len = set()
        # 每个采样值的字节数：3=24bit，2=16bit，4=32bit 浮点；启动时自动识别
        self.width = None
        self.endian = "big"
        self.mode = None
        self._cal = []
        self.cal_score = 0.0
        # 允许手动指定编码，自动识别不稳定时用来兜底
        if width in (2, 3, 4) and endian in ("big", "little"):
            self.width = int(width)
            self.endian = endian
            self.mode = (self.width, self.endian)
            self.cal_score = 1.0
            print("[EEG] 使用指定编码：%dbit %s"
                  % (self.width * 8, "大端" if endian == "big" else "小端"))

    def feed(self, chunk):
        """返回本次解析出的帧列表，每帧 shape=(n_ch,)"""
        out = []
        if chunk:
            self.buf += chunk
        while True:
            idx = self.buf.find(SYNC)
            if idx < 0:
                if len(self.buf) > 4096:
                    del self.buf[: len(self.buf) - 1]
                return out
            if idx:
                del self.buf[:idx]
                self.bad += idx
            if len(self.buf) < 5:
                return out
            ln = self.buf[3]
            if ln <= 0 or ln > LEN_MAX:
                del self.buf[0]
                self.bad += 1
                continue
            total = ln + 5
            if len(self.buf) < total:
                return out
            pkt = bytes(self.buf[:total])
            if (sum(pkt[: ln + 4]) & 0xFF) != pkt[ln + 4]:
                del self.buf[0]
                self.bad += 1
                continue
            del self.buf[:total]
            self.packets += 1
            ptype = pkt[2]
            ln = total - 5
            if ln not in self._seen_len:
                self._seen_len.add(ln)
                if len(self._seen_len) <= 8:
                    print("[EEG] 收到类型 %d 的包，载荷 %d 字节" % (ptype, ln))
            if ptype == 1 or (ptype == 0x5A and ln % 3 == 0):
                self.types[ptype] = self.types.get(ptype, 0) + 1
                try:
                    out.extend(self._decode_payload(pkt, ln))
                except Exception as exc:
                    self.decode_errors += 1
                    if self.decode_errors <= 2:
                        print("[EEG] 载荷解析失败（类型 %d，长度 %d）：%r"
                              % (ptype, ln, exc))
            else:
                self.unknown_types[ptype] = self.unknown_types.get(ptype, 0) + 1
        return out

    @staticmethod
    def _infer_channels(n):
        """由一包里的数值个数推断通道数。

        单采样包时 n 就是通道数；多采样包时取常见通道数的约数。
        本设备按 logs.txt 是 9 通道（A1/A2/F3/F4/C3/C4/O1/O2/Cz），
        所以 18 / 72 / 81 这类包长要能正确拆成 9 通道。
        """
        if n in COMMON_CH:
            return n
        for c in (9, 8, 7, 4, 2):
            if n % c == 0 and n // c <= 64:
                return c
        return n

    @staticmethod
    def _decode_values(raw, width, endian):
        """把一段字节按 (位宽, 端序) 解成数值序列。"""
        n = len(raw) // width
        if n <= 0:
            return np.zeros(0, dtype=np.float64)
        raw = raw[:n * width]
        if width == 3:
            a = np.frombuffer(raw, dtype=np.uint8).reshape(n, 3).astype(np.int32)
            if endian == "big":
                v = (a[:, 0] << 16) | (a[:, 1] << 8) | a[:, 2]
            else:
                v = (a[:, 2] << 16) | (a[:, 1] << 8) | a[:, 0]
            v = np.where(v >= 0x800000, v - 0x1000000, v)
            return v.astype(np.float64)
        if width == 2:
            return np.frombuffer(raw, dtype=">i2" if endian == "big" else "<i2").astype(np.float64)
        return np.frombuffer(raw, dtype=">f4" if endian == "big" else "<f4").astype(np.float64)

    def _calib_score(self, raws, width, endian):
        """用一阶自相关衡量“解码后是否像连续的脑电”。

        真实脑电相邻采样高度相关（接近 1）；字节序/位宽解错时是随机数（接近 0）。
        同时返回幅度中位数：位宽解错时（例如把 16bit 当 24bit）数值会被抬到满量程，
        幅度会异常大，用它在选择编码时做惩罚。
        """
        rows = []
        for raw in raws:
            v = self._decode_values(raw, width, endian)
            if v.size == 0:
                return 0.0, 0.0, 0
            rows.append(v)
        w = min(len(r) for r in rows)
        if w < 1 or len(rows) < 30:
            return 0.0, 0.0, w
        m = np.vstack([r[:w] for r in rows])
        scores = []
        for c in range(w):
            x = m[:, c]
            x = x - x.mean()
            d = float((x * x).sum())
            if d <= 1e-12:
                continue
            scores.append(float((x[:-1] * x[1:]).sum() / d))
        if not scores:
            return 0.0, 0.0, w
        centered = m - np.median(m, axis=0, keepdims=True)
        amp = float(np.median(np.abs(centered)))
        return float(np.clip(np.mean(scores), -1.0, 1.0)), amp, w

    def _calibrate(self):
        # 幅度上限：正常脑电远低于满量程；解错位宽时数值会被顶到近乎满量程
        limits = {3: 500000.0, 2: 20000.0, 4: 1.0e7}
        best = None
        for width, endian in ((3, "big"), (3, "little"), (2, "big"),
                              (2, "little"), (4, "little"), (4, "big")):
            try:
                score, amp, ch = self._calib_score(self._cal, width, endian)
            except Exception:
                continue
            pen = 0.0
            lim = limits.get(width, 1.0e7)
            if amp > lim:
                pen = 1.5 * (amp / lim - 1.0)
            if width == 3 and amp > 0.9 * 8388607.0:
                pen += 1.0
            score = score - min(3.0, pen)
            if best is None or score > best[0]:
                best = (score, width, endian, ch, amp)
        if best is not None and best[0] >= 0.25:
            _, self.width, self.endian, ch, amp = best
            self.cal_score = best[0]
            self.mode = (self.width, self.endian)
            print("[EEG] 自动识别编码：%dbit %s，%d 个通道序列，波形连续性 %.2f，幅度中位数 %.0f"
                  % (self.width * 8, "大端" if self.endian == "big" else "小端",
                     ch, self.cal_score, amp))
        else:
            self.width, self.endian = 3, "big"
            self.mode = (3, "big")
            self.cal_score = best[0] if best else 0.0
            print("[EEG] 编码自动识别失败（连续性 %.2f）：暂按 24bit 大端；"
                  "若数值接近满量程，检查电极/参考或原始波形" % self.cal_score)
        self._cal = []

    def _decode_payload(self, pkt, ln):
        self.last_len = int(ln)
        if ln not in self.lens and len(self.lens) < 8:
            self.lens.append(int(ln))
        raw = bytes(pkt[4: 4 + ln])

        if self.mode is None:
            # 先收几百个包做编码判定（2000 包/秒时约 0.15 秒）
            if raw:
                self._cal.append(raw)
            if len(self._cal) >= 300:
                self._calibrate()
            return []

        v = self._decode_values(raw, self.width, self.endian)
        n = int(v.size)
        if n <= 0:
            self.short_payload += 1
            return []

        if self.n_ch is None:
            self.n_ch = self._infer_channels(n)
            print("[EEG] 每包 %d 个数值 → 判定 %d 通道（之后按此通道数解析）"
                  % (n, self.n_ch))
        ch = self.n_ch
        if ch and n % ch == 0 and 1 <= n // ch <= 64:
            rows = v.reshape(-1, ch)
        elif self.auto_ch and 1 <= n <= 32:
            print("[EEG] 包长变化：%d 值 → 重新锁定 %d 通道" % (n, n))
            self.n_ch = n
            rows = v.reshape(1, n)
        else:
            self.mismatch += 1
            return []

        self.last_shape = rows.shape
        self.frames += rows.shape[0]
        return [rows[i] for i in range(rows.shape[0])]


class TCPServer:
    """监听 MultiDevice 的 TCP 转发（MultiDevice 作为客户端连进来）。"""

    def __init__(self, port, on_frames, host="127.0.0.1", name="EEG",
                 width=None, endian=None):
        self.port = int(port)
        self.host = host
        self.name = name
        self.on_frames = on_frames
        self.width = width
        self.endian = endian
        self._sock = None
        self._thread = None
        self._stop = False
        self._conns = 0
        self.rate = 0.0
        self._rate_t0 = time.monotonic()
        self._rate_n = 0
        self.parser = NFV2Parser(width=width, endian=endian)
        self._parsers = []
        self.last_ts = 0.0
        self.frames_delivered = 0
        self.cb_errors = 0
        self.last_error = ""
        self.last_shape = None
        self.channels = 0

    def summary(self):
        """聚合所有连接的解析情况，给前端“开始前检查”用。"""
        ps = self._parsers or [self.parser]
        unknown = {}
        for p in ps:
            for k, v in (p.unknown_types or {}).items():
                unknown[str(k)] = unknown.get(str(k), 0) + int(v)
        ch = next((p.n_ch for p in ps if p.n_ch), 0)
        types = {}
        for p in ps:
            for k, v in (p.types or {}).items():
                types[str(k)] = types.get(str(k), 0) + int(v)
        lens = []
        last_len = 0
        for p in ps:
            for x in p.lens:
                if x not in lens and len(lens) < 8:
                    lens.append(int(x))
            last_len = p.last_len or last_len
        return {
            "name": self.name,
            "port": int(self.port),
            "clients": int(self._conns),
            "rate": round(float(self.rate), 1),
            "packets": int(sum(p.packets for p in ps)),
            "bad": int(sum(p.bad for p in ps)),
            "unknown": unknown,
            "types": types,
            "lens": lens,
            "lastLen": int(last_len),
            "width": int(next((p.width for p in ps if p.width), 0)),
            "endian": next((p.endian for p in ps if p.mode), "big"),
            "calScore": round(float(max([p.cal_score for p in ps] or [0.0])), 3),
            "mismatch": int(sum(p.mismatch for p in ps)),
            "short": int(sum(p.short_payload for p in ps)),
            "decodeErrors": int(sum(p.decode_errors for p in ps)),
            "channels": int(ch or 0),
            "frames": int(sum(p.frames for p in ps)),
            "delivered": int(self.frames_delivered),
            "cbErrors": int(self.cb_errors),
            "lastError": self.last_error,
            "lastShape": list(self.last_shape) if self.last_shape else None,
        }

    def start(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((self.host, self.port))
        s.listen(4)
        s.settimeout(0.5)
        self._sock = s
        self._thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._thread.start()
        if self.host in ("0.0.0.0", "::"):
            print("[%s] TCP 监听 0.0.0.0:%d（本机转发填 127.0.0.1，另一台电脑填本机局域网 IP）"
                  % (self.name, self.port))
        else:
            print("[%s] TCP 监听 %s:%d ，请把 MultiDevice 的转发目标设为该地址"
                  % (self.name, self.host, self.port))

    def _accept_loop(self):
        while not self._stop:
            try:
                conn, addr = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            self._conns += 1
            print("[%s] 设备已接入 %s:%s" % (self.name, addr[0], addr[1]))
            threading.Thread(target=self._conn_loop, args=(conn,), daemon=True).start()

    def _conn_loop(self, conn):
        parser = NFV2Parser(width=self.width, endian=self.endian)
        self.parser = parser
        self._parsers.append(parser)
        conn.settimeout(1.0)
        deliv0 = self.frames_delivered
        try:
            while not self._stop:
                try:
                    chunk = conn.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                try:
                    frames = parser.feed(chunk)
                except Exception:
                    self.cb_errors += 1
                    self.last_error = "解析异常"
                    traceback.print_exc()
                    continue
                if frames:
                    self._rate_n += len(frames)
                    now = time.monotonic()
                    self.last_ts = now
                    dt = now - self._rate_t0
                    if dt >= 2.0:
                        self.rate = self._rate_n / dt
                        self._rate_t0 = now
                        self._rate_n = 0
                    self.channels = parser.n_ch or self.channels
                    try:
                        batch = np.vstack(frames)
                        self.on_frames(batch, now)
                        self.frames_delivered += len(frames)
                        self.last_shape = (int(batch.shape[0]), int(batch.shape[1]))
                    except Exception as exc:
                        # 不要因为回调异常把读线程弄死（否则包计数看起来正常但再也进不了解码）
                        self.cb_errors += 1
                        self.last_error = repr(exc)
                        if self.cb_errors <= 3:
                            traceback.print_exc()
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass
            self._conns = max(0, self._conns - 1)
            if parser in self._parsers:
                self._parsers.remove(parser)
            print("[%s] 设备断开（本连接：包 %d，坏包 %d，解析帧 %d，送入解码 %d，"
                  "通道 %s，未知类型 %s）"
                  % (self.name, parser.packets, parser.bad, parser.frames,
                     self.frames_delivered - deliv0, parser.n_ch or "?",
                     parser.unknown_types or "无"))

    def stop(self):
        self._stop = True
        try:
            if self._sock:
                self._sock.close()
        except OSError:
            pass


class TCPClient:
    """作为客户端连接 MultiDevice 的转发服务（Trainer 也是以客户端方式连它）。"""

    def __init__(self, host, port, on_frames, name="EEG"):
        self.host = host
        self.port = int(port)
        self.name = name
        self.on_frames = on_frames
        self._stop = False
        self._thread = None
        self._conns = 0
        self.rate = 0.0
        self._rate_t0 = time.monotonic()
        self._rate_n = 0
        self.parser = NFV2Parser()
        self._parsers = []
        self.last_ts = 0.0
        self.frames_delivered = 0
        self.cb_errors = 0
        self.last_error = ""
        self.last_shape = None
        self.channels = 0

    def summary(self):
        ps = self._parsers or [self.parser]
        unknown = {}
        for p in ps:
            for k, v in (p.unknown_types or {}).items():
                unknown[str(k)] = unknown.get(str(k), 0) + int(v)
        ch = next((p.n_ch for p in ps if p.n_ch), 0)
        types = {}
        for p in ps:
            for k, v in (p.types or {}).items():
                types[str(k)] = types.get(str(k), 0) + int(v)
        lens = []
        last_len = 0
        for p in ps:
            for x in p.lens:
                if x not in lens and len(lens) < 8:
                    lens.append(int(x))
            last_len = p.last_len or last_len
        return {
            "name": self.name,
            "port": int(self.port),
            "clients": int(self._conns),
            "rate": round(float(self.rate), 1),
            "packets": int(sum(p.packets for p in ps)),
            "bad": int(sum(p.bad for p in ps)),
            "unknown": unknown,
            "types": types,
            "lens": lens,
            "lastLen": int(last_len),
            "width": int(next((p.width for p in ps if p.width), 0)),
            "endian": next((p.endian for p in ps if p.mode), "big"),
            "calScore": round(float(max([p.cal_score for p in ps] or [0.0])), 3),
            "mismatch": int(sum(p.mismatch for p in ps)),
            "short": int(sum(p.short_payload for p in ps)),
            "decodeErrors": int(sum(p.decode_errors for p in ps)),
            "channels": int(ch or 0),
            "frames": int(sum(p.frames for p in ps)),
            "delivered": int(self.frames_delivered),
            "cbErrors": int(self.cb_errors),
            "lastError": self.last_error,
            "lastShape": list(self.last_shape) if self.last_shape else None,
        }

    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        print("[%s] TCP 客户端：连接 %s:%d（请先在 MultiDevice 里点开始转发）"
              % (self.name, self.host, self.port))

    def _run(self):
        while not self._stop:
            try:
                conn = socket.create_connection((self.host, self.port), timeout=3)
            except OSError as exc:
                print("[%s] 连接 %s:%d 失败：%r，2 秒后重试"
                      % (self.name, self.host, self.port, exc))
                time.sleep(2)
                continue

            self._conns = 1
            print("[%s] 已连接 MultiDevice %s:%d" % (self.name, self.host, self.port))
            parser = NFV2Parser()
            self.parser = parser
            self._parsers.append(parser)
            conn.settimeout(1.0)
            deliv0 = self.frames_delivered
            try:
                while not self._stop:
                    try:
                        chunk = conn.recv(65536)
                    except socket.timeout:
                        continue
                    if not chunk:
                        break
                    try:
                        frames = parser.feed(chunk)
                    except Exception:
                        self.cb_errors += 1
                        self.last_error = "解析异常"
                        traceback.print_exc()
                        continue
                    if frames:
                        self._rate_n += len(frames)
                        now = time.monotonic()
                        self.last_ts = now
                        dt = now - self._rate_t0
                        if dt >= 2.0:
                            self.rate = self._rate_n / dt
                            self._rate_t0 = now
                            self._rate_n = 0
                        self.channels = parser.n_ch or self.channels
                        try:
                            batch = np.vstack(frames)
                            self.on_frames(batch, now)
                            self.frames_delivered += len(frames)
                            self.last_shape = (int(batch.shape[0]), int(batch.shape[1]))
                        except Exception as exc:
                            self.cb_errors += 1
                            self.last_error = repr(exc)
                            if self.cb_errors <= 3:
                                traceback.print_exc()
            except OSError:
                pass
            finally:
                try:
                    conn.close()
                except OSError:
                    pass
                self._conns = 0
                if parser in self._parsers:
                    self._parsers.remove(parser)
                print("[%s] 与 MultiDevice 断开（包 %d，坏包 %d，解析帧 %d，送入解码 %d，"
                      "通道 %s，未知类型 %s）"
                      % (self.name, parser.packets, parser.bad, parser.frames,
                         self.frames_delivered - deliv0, parser.n_ch or "?",
                         parser.unknown_types or "无"))
            if not self._stop:
                time.sleep(2)

    def stop(self):
        self._stop = True


class BDFTailer:
    """增量读取 BDF（MultiDevice 录制的 .bdf），把新数据块推给回调。"""

    def __init__(self, path, on_frames, name="BDF"):
        self.path = path
        self.on_frames = on_frames
        self.name = name
        self.n_ch = 0
        self.fs = 0.0
        self.spr = 0
        self._stop = False
        self._thread = None
        self._record_bytes = 0
        self._scale = None
        self._is_bdf = True
        self.labels = []

    def _parse_header(self, f):
        head = f.read(256)
        if len(head) < 256:
            raise ValueError("BDF 头不足 256 字节")
        ns = int(head[252:256].decode("ascii", "ignore").strip() or 0)
        duration = float(head[244:252].decode("ascii", "ignore").strip() or 1.0)
        if ns <= 0:
            raise ValueError("BDF 头解析失败：通道数为 0")
        header_bytes = int(head[184:192].decode("ascii", "ignore").strip() or 0)
        if header_bytes <= 0:
            header_bytes = 256 + ns * 256
        self.n_ch = ns
        self.labels = []
        self.spr = 0
        pmin, pmax, dmin, dmax = [], [], [], []
        for i in range(ns):
            sig = f.read(256)
            if len(sig) < 256:
                raise ValueError("BDF 通道头不完整")
            self.labels.append(sig[0:16].decode("ascii", "ignore").strip())
            pmin.append(float(sig[104:112].decode("ascii", "ignore").strip() or -1))
            pmax.append(float(sig[112:120].decode("ascii", "ignore").strip() or 1))
            dmin.append(int(float(sig[120:128].decode("ascii", "ignore").strip() or -1)))
            dmax.append(int(float(sig[128:136].decode("ascii", "ignore").strip() or 1)))
            self.spr = int(sig[216:224].decode("ascii", "ignore").strip() or 0)
        if self.spr <= 0:
            raise ValueError("BDF 每记录采样点为 0")
        self.fs = self.spr / duration if duration > 0 else 0.0
        self._is_bdf = True
        scale = []
        for i in range(ns):
            span = dmax[i] - dmin[i]
            k = (pmax[i] - pmin[i]) / span if span else 1.0
            scale.append((k, pmin[i] - dmin[i] * k))
        self._scale = scale
        self._record_bytes = ns * self.spr * (3 if self._is_bdf else 2)
        return header_bytes

    def start(self):
        if not os.path.exists(self.path):
            raise FileNotFoundError(self.path)
        f = open(self.path, "rb", buffering=0)
        try:
            offset = self._parse_header(f)
        finally:
            f.close()
        print("[%s] %s  通道=%d  采样率=%.1fHz  通道名=%s"
              % (self.name, os.path.basename(self.path), self.n_ch, self.fs, ",".join(self.labels[:8])))
        self._thread = threading.Thread(target=self._loop, args=(offset,), daemon=True)
        self._thread.start()

    def _loop(self, offset):
        pending = bytearray()
        while not self._stop:
            try:
                size = os.path.getsize(self.path)
            except OSError:
                time.sleep(0.1)
                continue
            if size > offset:
                try:
                    with open(self.path, "rb") as f:
                        f.seek(offset)
                        chunk = f.read(size - offset)
                except OSError:
                    time.sleep(0.2)
                    continue
                offset += len(chunk)
                pending += chunk
            while len(pending) >= self._record_bytes:
                rec = bytes(pending[: self._record_bytes])
                del pending[: self._record_bytes]
                frames = self._decode_record(rec)
                if frames is not None and len(frames):
                    self.on_frames(frames, time.monotonic())
            time.sleep(0.05)

    def _decode_record(self, rec):
        ns, spr = self.n_ch, self.spr
        if self._is_bdf:
            raw = np.frombuffer(rec, dtype=np.uint8).reshape(ns, spr, 3).astype(np.int32)
            v = raw[:, :, 0] | (raw[:, :, 1] << 8) | (raw[:, :, 2] << 16)
            v = np.where(v >= 0x800000, v - 0x1000000, v).astype(np.float64)
        else:
            v = np.frombuffer(rec, dtype="<i2").reshape(ns, spr).astype(np.float64)
        for i in range(ns):
            k, b = self._scale[i]
            v[i] = v[i] * k + b
        return v.T.astype(np.float32)

    def stop(self):
        self._stop = True


class SynthEEG:
    """实时生成合成脑电，用于无设备时验证整条链路。"""

    def __init__(self, fs=1000.0, n_ch=8, seed=1):
        self.fs = float(fs)
        self.n_ch = int(n_ch)
        self.target_freq = None
        self._rng = np.random.default_rng(seed)
        self._phase = self._rng.uniform(0, 2 * np.pi, (self.n_ch, 1))
        self._alpha_phase = self._rng.uniform(0, 2 * np.pi, (self.n_ch, 1))
        self._acc = np.zeros((self.n_ch, 1))
        self._t = 0
        self._lock = threading.Lock()
        self._stop = False
        self._thread = None
        self.on_frames = None

    def set_target(self, freq):
        with self._lock:
            self.target_freq = freq

    def start(self, on_frames):
        self.on_frames = on_frames
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def _loop(self):
        block = int(self.fs * 0.02)
        nxt = time.monotonic()
        while not self._stop:
            with self._lock:
                tf = self.target_freq
            t = (self._t + np.arange(block)) / self.fs
            noise = self._rng.normal(0, 0.9, (self.n_ch, block))
            self._acc = 0.96 * self._acc[:, -1][:, None] + noise
            x = self._acc.copy()
            x += 0.30 * np.sin(2 * np.pi * 9.35 * t + self._alpha_phase)
            if tf:
                x += 0.85 * (
                    np.sin(2 * np.pi * tf * t + self._phase)
                    + 0.3 * np.sin(2 * np.pi * 2 * tf * t + self._phase * 0.7)
                )
            self._t += block
            self.on_frames(x.T.astype(np.float32), time.monotonic())
            nxt += block / self.fs
            dt = nxt - time.monotonic()
            if dt > 0:
                time.sleep(dt)
            else:
                nxt = time.monotonic()

    def stop(self):
        self._stop = True
