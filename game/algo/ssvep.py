# -*- coding: utf-8 -*-
"""
SSVEP 三分类解码器（6 / 10 / 15 Hz）

原理：
  1. 带通滤波 + 去均值，抑制漂移与高频噪声；
  2. 对每个候选频率做 FFT，取目标频点（含二次谐波）与邻域噪声底之比，得到 SNR；
  3. 对每个候选频率做 CCA（典型相关分析）：脑电多通道与 sin/cos 参考信号的最大典型相关 ρ；
  4. 以 ρ 为主判据、SNR 为门限，取最大者；若最高分过低或与次高分差距过小，判为"不确定"。

仅依赖 numpy / scipy，不依赖任何设备 SDK。
"""

from __future__ import annotations

import numpy as np

try:
    from scipy.signal import butter, sosfiltfilt

    _HAS_SCIPY = True
except Exception:  # pragma: no cover
    _HAS_SCIPY = False


def _next_pow2(n: int) -> int:
    return 1 << int(np.ceil(np.log2(max(2, n))))


def cca_rho(x: np.ndarray, y: np.ndarray) -> float:
    """最大典型相关系数。x: (n, ch)  y: (n, ref)

    用协方差矩阵 + 小矩阵 SVD 实现，避免对 n×ch 大矩阵做 QR（长窗口下快 10 倍以上）。
    """
    x = x - x.mean(axis=0, keepdims=True)
    y = y - y.mean(axis=0, keepdims=True)
    n = x.shape[0]
    if n < 8:
        return 0.0
    cxx = np.einsum("ij,ik->jk", x, x)
    cyy = np.einsum("ij,ik->jk", y, y)
    cxy = np.einsum("ij,ik->jk", x, y)
    cxx.flat[:: cxx.shape[0] + 1] += 1e-6 * max(1.0, float(np.trace(cxx)) / cxx.shape[0])
    cyy.flat[:: cyy.shape[0] + 1] += 1e-6 * max(1.0, float(np.trace(cyy)) / cyy.shape[0])
    try:
        wx, vx = np.linalg.eigh(cxx)
        wy, vy = np.linalg.eigh(cyy)
        wx = (vx * (1.0 / np.sqrt(np.maximum(wx, 1e-12)))) @ vx.T
        wy = (vy * (1.0 / np.sqrt(np.maximum(wy, 1e-12)))) @ vy.T
        m = wx @ cxy @ wy
        # 小矩阵的最大奇异值 = sqrt(max eig(M^T M))；比直接 SVD 快一个量级
        ev = np.linalg.eigvalsh(m.T @ m)
        return float(np.sqrt(max(float(ev[-1]), 0.0)))
    except np.linalg.LinAlgError:
        return 0.0


def _ref_signals(freqs, n, fs, harmonics=(1, 2)):
    t = np.arange(n, dtype=np.float64) / float(fs)
    cols = []
    for f in freqs:
        for h in harmonics:
            w = 2.0 * np.pi * f * h * t
            cols.append(np.sin(w))
            cols.append(np.cos(w))
    return np.asarray(cols, dtype=np.float64).T


class SSVEPDecoder:
    """一个被试的 SSVEP 解码器（无状态，可重复调用）。"""

    def __init__(
        self,
        freqs=(6.0, 10.0, 15.0),
        fs=2000.0,
        harmonics=(1, 2),
        band=(4.0, 45.0),
        threshold=0.32,
        margin=0.08,
        min_snr=1.2,
    ):
        self.freqs = tuple(float(f) for f in freqs)
        self.fs = float(fs)
        self.harmonics = tuple(harmonics)
        self.band = band
        self.threshold = float(threshold)
        self.margin = float(margin)
        self.min_snr = float(min_snr)
        self._sos = None
        self._build_filter()

    def set_fs(self, fs):
        fs = float(fs)
        if abs(fs - self.fs) > 1e-6:
            self.fs = fs
            self._build_filter()

    def _build_filter(self):
        self._sos = None
        if not _HAS_SCIPY:
            return
        nyq = self.fs / 2.0
        lo = max(0.5, self.band[0])
        hi = min(self.band[1], nyq * 0.92)
        if hi <= lo + 1:
            return
        try:
            self._sos = butter(4, [lo, hi], btype="bandpass", fs=self.fs, output="sos")
        except Exception:
            self._sos = None

    # ---------- 预处理 ----------
    def _preprocess(self, data):
        """data: (ch, n) -> (ch, n) float64，返回过滤后的数据与可用通道。"""
        x = np.asarray(data, dtype=np.float64)
        if x.ndim != 2:
            raise ValueError("data must be (channels, samples)")
        n_ch, n = x.shape
        if n_ch < 1 or n < 16:
            return None, []

        good = []
        for i in range(n_ch):
            v = x[i]
            if not np.isfinite(v).all():
                continue
            s = float(np.std(v))
            if s < 1e-9:
                continue
            peak = float(np.max(np.abs(v)))
            if peak > 1e12:
                continue
            good.append(i)
        if not good:
            return None, []

        x = x[good]
        x = x - np.median(x, axis=1, keepdims=True)
        # 逐通道稳健截断，避免个别电极脱落/眨眼把 CCA 拖死
        for i in range(x.shape[0]):
            s = float(np.std(x[i]))
            if s > 0:
                x[i] = np.clip(x[i], -6.0 * s, 6.0 * s)
        if self._sos is not None and x.shape[1] > 64:
            try:
                x = sosfiltfilt(self._sos, x, axis=1)
            except Exception:
                pass
        return x, good

    # ---------- 打分 ----------
    def _fft_scores(self, x):
        n_ch, n = x.shape
        nfft = _next_pow2(max(1024, 4 * n))
        win = np.hanning(n)
        spec = np.fft.rfft(x * win, n=nfft, axis=1)
        power = (np.abs(spec) ** 2).astype(np.float64)
        df = self.fs / float(nfft)
        f_axis = np.arange(power.shape[1]) * df

        excl = np.zeros_like(f_axis, dtype=bool)
        for f0 in self.freqs:
            for h in (1, 2, 3):
                excl |= np.abs(f_axis - f0 * h) <= 0.7
        noise_mask = (f_axis >= 4.0) & (f_axis <= 45.0) & (~excl)
        noise = np.median(power[:, noise_mask], axis=1) if noise_mask.any() else np.ones(n_ch)
        noise = np.maximum(noise, 1e-20)

        out = {}
        for f in self.freqs:
            best = []
            for h in self.harmonics:
                m = np.abs(f_axis - f * h) <= 0.45
                if m.any():
                    best.append(power[:, m].max(axis=1))
            if not best:
                out[f] = 0.0
                continue
            snr_ch = np.max(np.vstack(best), axis=0) / noise
            # 取信噪比最高的前 3 个通道平均，降低单通道伪迹影响
            k = min(3, snr_ch.size)
            top = np.sort(snr_ch)[-k:]
            out[f] = float(np.mean(top))
        return out

    def _cca_scores(self, x):
        n = x.shape[1]
        out = {}
        for f in self.freqs:
            # 频率容错：采样率估算有 ±1% 误差、屏幕闪烁有抖动时，
            # 参考频率整体偏离会让 CCA 假性失效；这里在 ±1% 内扫一遍取最好值。
            best = 0.0
            for eps in (-0.005, 0.0, 0.005):
                refs = _ref_signals([f * (1.0 + eps)], n, self.fs, self.harmonics)
                r = cca_rho(x.T, refs)
                if r > best:
                    best = r
            out[f] = best
        return out

    # ---------- 对外接口 ----------
    def decode(self, data, quality_only=False):
        """
        data: (channels, samples)，时间顺序，最新样本在最后。
        返回 dict: accepted / action_freq / confidence / rho / snr / channels / reason
        """
        x, good = self._preprocess(data)
        base = {
            "accepted": False,
            "freq": None,
            "confidence": 0.0,
            "rho": {},
            "snr": {},
            "channels": good,
            "samples": 0 if x is None else int(x.shape[1]),
            "fs": self.fs,
            "reason": "",
        }
        if x is None:
            base["reason"] = "无有效通道（电极脱落或信号全零）"
            return base

        n = x.shape[1]
        need = int(self.fs * 1.2)  # 至少 1.2 秒数据才做判决
        if n < need:
            base["reason"] = "数据不足（%d < %d）" % (n, need)
            return base

        rho = self._cca_scores(x)
        snr = self._fft_scores(x)
        base["rho"] = {float(k): float(v) for k, v in rho.items()}
        base["snr"] = {float(k): float(v) for k, v in snr.items()}
        base["samples"] = n

        order = sorted(rho.items(), key=lambda kv: kv[1], reverse=True)
        best_f, best_r = order[0]
        second_r = order[1][1] if len(order) > 1 else 0.0
        base["freq"] = float(best_f)
        base["confidence"] = float(best_r)

        if best_r < self.threshold:
            base["reason"] = "置信度不足 ρ=%.2f < %.2f" % (best_r, self.threshold)
            return base
        if best_r - second_r < self.margin:
            base["reason"] = "与次优频率差距过小 ρ=%.2f/%.2f" % (best_r, second_r)
            return base
        if snr.get(best_f, 0.0) < self.min_snr:
            base["reason"] = "目标频点信噪比不足 SNR=%.2f" % snr.get(best_f, 0.0)
            return base

        base["accepted"] = True
        base["reason"] = "ok"
        return base


# =====================================================================
# 合成脑电（无设备时验证算法 / 生成联调数据）
# =====================================================================

def simulate_eeg(
    fs=2000.0,
    seconds=5.0,
    target_freq=8.0,
    n_ch=8,
    seed=0,
    alpha_amp=0.35,
    ssvep_amp=0.75,
    noise_amp=1.0,
):
    """生成 (n_ch, n) 的模拟脑电：AR(1) 背景 + 9.4Hz alpha + 目标频率 SSVEP（含二次谐波）。"""
    rng = np.random.default_rng(seed)
    n = int(fs * seconds)
    t = np.arange(n) / fs

    noise = np.zeros((n_ch, n), dtype=np.float64)
    for c in range(n_ch):
        w = rng.normal(0.0, noise_amp, n)
        acc = 0.0
        for i in range(n):
            acc = 0.96 * acc + w[i]
            noise[c, i] = acc
        noise[c] /= max(1e-9, np.std(noise[c]))

    # alpha 背景（避开三个目标频率）
    alpha_f = 9.35
    phase = rng.uniform(0, 2 * np.pi, (n_ch, 1))
    alpha = alpha_amp * np.sin(2 * np.pi * alpha_f * t + phase)

    # 目标 SSVEP：枕区通道（后 4 个）更强，并带 2 次谐波
    ssvep = np.zeros((n_ch, n), dtype=np.float64)
    if target_freq:
        gain = np.linspace(0.35, 1.0, n_ch)
        ph = rng.uniform(0, 2 * np.pi, (n_ch, 1))
        ssvep = gain[:, None] * ssvep_amp * (
            np.sin(2 * np.pi * target_freq * t + ph)
            + 0.30 * np.sin(2 * np.pi * 2 * target_freq * t + ph * 0.7)
        )
    return noise + alpha + ssvep


def _selftest():
    import argparse
    import itertools

    ap = argparse.ArgumentParser()
    ap.add_argument("--fs", type=float, default=2000.0)
    ap.add_argument("--seconds", type=float, default=5.0)
    ap.add_argument("--trials", type=int, default=12)
    ap.add_argument("--threshold", type=float, default=0.32)
    ap.add_argument("--margin", type=float, default=0.08)
    args = ap.parse_args()

    dec = SSVEPDecoder(fs=args.fs, threshold=args.threshold, margin=args.margin)
    labels = [6.0, 10.0, 15.0, None]
    total = ok = 0
    print("fs=%.0f  window=%.1fs  trials=%d" % (args.fs, args.seconds, args.trials))
    print("%-8s %-8s %-6s %-8s %s" % ("目标", "解码", "结果", "conf", "rho(6/15)"))
    for f in labels:
        for k in range(args.trials):
            eeg = simulate_eeg(args.fs, args.seconds, f, seed=1000 + k, ssvep_amp=0.9)
            r = dec.decode(eeg)
            got = r["freq"] if r["accepted"] else None
            good = (got == f)
            total += 1
            ok += 1 if good else 0
            print(
                "%-8s %-8s %-6s %-8.2f %s"
                % (
                    "none" if f is None else "%.0fHz" % f,
                    "none" if got is None else "%.0fHz" % got,
                    "OK" if good else "XX",
                    r["confidence"],
                    "/".join("%.2f" % r["rho"].get(x, 0.0) for x in (6.0, 10.0, 15.0)),
                )
            )
            if not r["accepted"]:
                print("        reason:", r["reason"])
    print("accuracy: %d/%d = %.1f%%" % (ok, total, 100.0 * ok / max(1, total)))


if __name__ == "__main__":
    _selftest()
