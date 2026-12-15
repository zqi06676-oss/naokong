# -*- coding: utf-8 -*-
"""
放松 / 专注 状态解码器（思维控制范式）

原理：
  放松：枕区 alpha 节律（8–13 Hz）相对功率升高；
  专注：alpha 相对功率下降、beta（13–30 Hz）相对功率升高。

  1. 用 Welch 估计每个通道的功率谱；
  2. 计算 theta / alpha / beta 的相对功率（除以 4–30 Hz 总功率）；
  3. 维护最近 60 秒 alpha 相对功率的中位数作为个人基线；
  4. alpha / 基线 ≥ relax_k → 放松（蓄能）
     alpha / 基线 ≤ focus_k → 专注（攻击）
     中间区域 → 不识别，本 tick 不出招。

仅依赖 numpy，可选 scipy（有 scipy 时 Welch 更稳）。
"""

from __future__ import annotations

import threading
import time
from collections import deque

import numpy as np

try:
    from scipy.signal import welch

    _HAS_SCIPY = True
except Exception:  # pragma: no cover
    _HAS_SCIPY = False


BAND_THETA = (4.0, 8.0)
BAND_ALPHA = (8.0, 13.0)
BAND_BETA = (13.0, 30.0)
BAND_TOTAL = (4.0, 30.0)

_trapz = getattr(np, "trapezoid", None) or np.trapz


def _psd(x, fs):
    """x: (ch, n) -> (freq, psd(ch, freq))。"""
    n = int(x.shape[-1])
    if _HAS_SCIPY:
        nperseg = int(min(n, max(256, fs * 2)))
        nperseg = max(64, min(nperseg, n))
        f, p = welch(x, fs=fs, nperseg=nperseg, noverlap=nperseg // 2, axis=-1)
        return f, p
    win = np.hanning(n)
    nfft = 1 << int(np.ceil(np.log2(max(2, n))))
    spec = np.fft.rfft(x * win, n=nfft, axis=-1)
    p = (np.abs(spec) ** 2) / max(1e-12, fs * n)
    f = np.fft.rfftfreq(nfft, 1.0 / fs)
    return f, p


def _band_power(f, p, lo, hi):
    m = (f >= lo) & (f < hi)
    if not np.any(m):
        return np.zeros(p.shape[:-1], dtype=np.float64)
    return _trapz(p[..., m], f[m], axis=-1)


def _clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


class StateDecoder:
    """一个被试的放松/专注解码器（有滚动基线，需按时间顺序调用）。"""

    # 绝对阈值：兜底用。相对基线的变化优先，避免“专注时 alpha 仍偏高”被误判成放松。
    ABS_RELAX = 0.38
    ABS_FOCUS = 0.18

    def __init__(self, fs=2000.0, relax_k=1.15, focus_k=0.85,
                 warmup=3, history=40, min_seconds=1.2,
                 abs_relax=None, abs_focus=None):
        self.fs = float(fs)
        self.relax_k = float(relax_k)
        self.focus_k = float(focus_k)
        self.warmup = int(warmup)
        self.min_seconds = float(min_seconds)
        self.history = deque(maxlen=int(history))
        self.beta_history = deque(maxlen=int(history))
        self.abs_relax = float(self.ABS_RELAX if abs_relax is None else abs_relax)
        self.abs_focus = float(self.ABS_FOCUS if abs_focus is None else abs_focus)
        # 个人基线：开机后前 warmup 个“非专注”窗口的中位数，随后只做极慢漂移
        self._base = None

    def set_fs(self, fs):
        fs = float(fs)
        if fs > 0:
            self.fs = fs

    def _preprocess(self, data):
        x = np.asarray(data, dtype=np.float64)
        if x.ndim != 2:
            raise ValueError("data must be (channels, samples)")
        if x.shape[0] < 1 or x.shape[1] < 16:
            return None, []
        good = []
        for i in range(x.shape[0]):
            v = x[i]
            if not np.isfinite(v).all():
                continue
            s = float(np.std(v))
            if s < 1e-9:
                continue
            if float(np.max(np.abs(v))) > 1e12:
                continue
            good.append(i)
        if not good:
            return None, []
        x = x[good]
        x = x - np.mean(x, axis=1, keepdims=True)
        # 逐通道稳健截断，避免眨眼/电极跳动把功率谱抬高
        for i in range(x.shape[0]):
            s = float(np.std(x[i]))
            if s > 0:
                x[i] = np.clip(x[i], -6.0 * s, 6.0 * s)
        return x, good

    def decode(self, data, update=True, quality_only=False):
        """data: (channels, samples)，最新样本在最后。"""
        base = {
            "accepted": False,
            "action": None,
            "confidence": 0.0,
            "alpha": 0.0,
            "beta": 0.0,
            "theta": 0.0,
            "baseline": 0.0,
            "ratio": 1.0,
            "focus": 0.0,
            "relax": 0.0,
            "peak": 0.0,
            "rms": 0.0,
            "channels": [],
            "samples": 0,
            "fs": self.fs,
            "reason": "",
        }

        raw = np.asarray(data, dtype=np.float64)
        if raw.size:
            finite = raw[np.isfinite(raw)]
            if finite.size:
                # 削顶判定必须去掉直流偏置：设备转发的原始值常带很大 DC 偏移，
                # 直接用 |x| 会被偏置顶到满量程，导致整窗永远被判“削顶”。
                centered = finite - np.median(finite)
                base["peak"] = float(np.max(np.abs(centered)))
                base["rms"] = float(np.sqrt(np.mean(centered ** 2)))
            # 24bit 满量程 8388607；去直流后仍接近满量程，说明真的削顶
            if base["peak"] >= 7500000.0:
                base["reason"] = "信号接近满量程（削顶），本次不出招；先调小增益/检查参考与接触"
                return base

        x, good = self._preprocess(data)
        if x is None:
            base["reason"] = "无有效通道（电极脱落或信号全零）"
            return base

        n = int(x.shape[1])
        base["samples"] = n
        base["channels"] = good
        if n < int(self.fs * self.min_seconds):
            base["reason"] = "数据不足（%.1fs）" % (n / max(1.0, self.fs))
            return base

        f, p = _psd(x, self.fs)
        total = _band_power(f, p, *BAND_TOTAL)
        alpha = _band_power(f, p, *BAND_ALPHA)
        beta = _band_power(f, p, *BAND_BETA)
        theta = _band_power(f, p, *BAND_THETA)

        valid = total > 1e-12
        if not np.any(valid):
            base["reason"] = "信号能量过低（检查电极接触）"
            return base

        alpha_rel = alpha[valid] / total[valid]
        beta_rel = beta[valid] / total[valid]
        theta_rel = theta[valid] / total[valid]
        alpha_rel = float(np.median(alpha_rel))
        beta_rel = float(np.median(beta_rel))
        theta_rel = float(np.median(theta_rel))

        if not np.isfinite(alpha_rel) or alpha_rel <= 1e-6:
            base["reason"] = "alpha 功率异常，检查信号"
            return base

        base["alpha"] = round(alpha_rel, 4)
        base["beta"] = round(beta_rel, 4)
        base["theta"] = round(theta_rel, 4)

        # 个人基线：前 warmup 个“非专注”窗口的中位数确定，之后只做极慢漂移。
        # 专注窗口不参与基线，否则基线会被自身拉低，ratio 恒定≈1，长期不出招。
        if self._base is None and update and len(self.history) >= self.warmup:
            self._base = min(0.95, max(0.30, float(np.median(self.history))))
        baseline = self._base if self._base is not None else 0.30
        baseline = max(1e-6, baseline)
        base["baseline"] = round(baseline, 4)

        ratio = alpha_rel / baseline
        base["ratio"] = round(ratio, 4)
        base["relax"] = round(100.0 * _clamp(max(
            (ratio - 1.0) / max(0.01, self.relax_k - 1.0),
            (alpha_rel - self.abs_focus) / max(0.01, self.abs_relax - self.abs_focus))), 1)
        base["focus"] = round(100.0 * _clamp(max(
            (1.0 - ratio) / max(0.01, 1.0 - self.focus_k),
            (self.abs_relax - alpha_rel) / max(0.01, self.abs_relax - self.abs_focus))), 1)
        base["confidence"] = round(_clamp(abs(ratio - 1.0) / 0.20), 3)

        if quality_only:
            base["accepted"] = True
            base["reason"] = "ok"
            return base

        # 相对基线优先：专注时 alpha 仍可能高于绝对阈值，先判相对下降才不会被抢成“放松”
        if ratio >= self.relax_k:
            action = "charge"
            reason = "放松：alpha 相对功率高于基线 %.0f%%" % ((ratio - 1.0) * 100.0)
            base["confidence"] = round(_clamp(max(
                abs(ratio - 1.0) / 0.25,
                (alpha_rel - self.abs_focus) / max(0.01, self.abs_relax - self.abs_focus))), 3)
        elif ratio <= self.focus_k:
            action = "attack"
            reason = "专注：alpha 相对功率低于基线 %.0f%%" % ((1.0 - ratio) * 100.0)
            base["confidence"] = round(_clamp(max(
                abs(ratio - 1.0) / 0.25,
                (self.abs_relax - alpha_rel) / max(0.01, self.abs_relax - self.abs_focus))), 3)
        elif alpha_rel >= self.abs_relax:
            action = "charge"
            reason = "放松：alpha 相对功率 %.2f ≥ %.2f" % (alpha_rel, self.abs_relax)
            base["confidence"] = round(_clamp(max(
                abs(ratio - 1.0) / 0.25,
                (alpha_rel - self.abs_focus) / max(0.01, self.abs_relax - self.abs_focus))), 3)
        elif alpha_rel <= self.abs_focus:
            action = "attack"
            reason = "专注：alpha 相对功率 %.2f ≤ %.2f" % (alpha_rel, self.abs_focus)
            base["confidence"] = round(_clamp(max(
                abs(ratio - 1.0) / 0.25,
                (self.abs_relax - alpha_rel) / max(0.01, self.abs_relax - self.abs_focus))), 3)
        else:
            action = None
            reason = "状态处于中间区域（alpha %.2f / 基线 %.2f），本次不出招" % (alpha_rel, baseline)

        # 基线维护：专注窗口不参与，避免把专注水平当成放松基线
        if update and action != "attack":
            self.history.append(alpha_rel)
            self.beta_history.append(beta_rel)
            if self._base is not None:
                # 只允许极慢漂移，避免几次呼吸就把基线带到当前值
                self._base += 0.02 * (alpha_rel - self._base)
                self._base = min(0.95, max(0.12, self._base))

        if action is None:
            base["reason"] = reason
            return base

        base["accepted"] = True
        base["action"] = action
        base["reason"] = reason
        return base


# =====================================================================
# 合成状态脑电（无设备时验证算法链路）
# =====================================================================

class StateSynthEEG:
    """交替生成“放松（alpha 强）”与“专注（alpha 抑制）”的 8 通道脑电。

    每个状态持续 state_seconds 秒，线程按 chunk 秒推送 (frames, ts)。
    """

    def __init__(self, fs=1000.0, n_ch=8, seed=0, state_seconds=8.0, chunk=0.02):
        self.fs = float(fs)
        self.n_ch = int(n_ch)
        self.state_seconds = float(state_seconds)
        self.chunk = float(chunk)
        self.rng = np.random.default_rng(seed)
        self.state = "relax"
        self._stop = False
        self._thread = None
        self._phase = self.rng.uniform(0, 2 * np.pi, (self.n_ch, 1))
        self._beta_phase = self.rng.uniform(0, 2 * np.pi, (self.n_ch, 1))

    def start(self, callback):
        def run():
            t0 = time.monotonic()
            last_state = -1
            acc = np.zeros((self.n_ch, 0), dtype=np.float64)
            n = max(1, int(self.fs * self.chunk))
            while not self._stop:
                elapsed = time.monotonic() - t0
                slot = int(elapsed // self.state_seconds)
                self.state = "relax" if slot % 2 == 0 else "focus"
                if slot != last_state:
                    last_state = slot
                    print("[合成] 状态切换 → %s" % ("放松" if self.state == "relax" else "专注"))

                t = np.arange(n, dtype=np.float64) / self.fs + elapsed
                noise = self.rng.normal(0.0, 0.35, (self.n_ch, n))
                # alpha 8–12Hz：放松时强，专注时被抑制
                alpha_amp = 0.95 if self.state == "relax" else 0.16
                alpha = alpha_amp * np.sin(2 * np.pi * 10.0 * t + self._phase)
                # 专注时 beta 略增强
                beta_amp = 0.10 if self.state == "relax" else 0.42
                beta = beta_amp * np.sin(2 * np.pi * 19.0 * t + self._beta_phase)
                gain = np.linspace(0.5, 1.0, self.n_ch)[:, None]
                frames = (noise + gain * (alpha + beta)).astype(np.float32)
                # bridge 的 Ring 约定：(samples, channels)
                callback(frames.T, time.monotonic())
                time.sleep(self.chunk)

        self._stop = False
        self._thread = threading.Thread(target=run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop = True


if __name__ == "__main__":
    # 快速自测：合成放松/专注各 6 秒，看解码是否命中
    dec = StateDecoder(fs=1000.0)
    gen = StateSynthEEG(fs=1000.0, seed=1, state_seconds=6.0)
    buf = deque(maxlen=6000)
    import sys

    for state, amp in (("relax", 0.95), ("focus", 0.16), ("relax", 0.95), ("focus", 0.16)):
        t = np.arange(5000) / 1000.0
        ph = np.random.uniform(0, 2 * np.pi, (8, 1))
        x = np.random.randn(8, 5000) * 0.35
        x += np.linspace(0.5, 1.0, 8)[:, None] * amp * np.sin(2 * np.pi * 10 * t + ph)
        if state == "focus":
            x += 0.42 * np.sin(2 * np.pi * 19 * t + ph)
        r = dec.decode(x)
        print(state, "->", r["action"], "accepted", r["accepted"],
              "ratio", r["ratio"], "reason", r["reason"])
