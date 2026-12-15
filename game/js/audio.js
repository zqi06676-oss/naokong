/* =========================================================
   音效引擎 · WebAudio 合成，无外部音频文件
   ========================================================= */
window.Sfx = (function () {
  'use strict';

  var ctx = null;
  var master = null;
  var enabled = true;
  var noiseBuf = null;

  function ensure() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.26;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') {
      try { ctx.resume(); } catch (e) { /* ignore */ }
    }
    return ctx;
  }

  function tone(freq, dur, type, vol, delay, endFreq) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function getNoise() {
    if (noiseBuf) return noiseBuf;
    var len = Math.floor(ctx.sampleRate * 1.0);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = noiseBuf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  function noise(dur, vol, filterType, freq, delay) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var src = ctx.createBufferSource();
    src.buffer = getNoise();
    var filter = ctx.createBiquadFilter();
    filter.type = filterType || 'bandpass';
    filter.frequency.setValueAtTime(freq || 1200, t0);
    filter.Q.value = 0.8;
    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  function play(name) {
    if (!enabled) return;
    if (!ensure()) return;
    switch (name) {
      case 'click':
        tone(880, 0.07, 'sine', 0.08);
        break;
      case 'lock':
        tone(620, 0.08, 'triangle', 0.1);
        tone(930, 0.12, 'triangle', 0.09, 0.07);
        break;
      case 'stim':
        tone(320, 0.18, 'sine', 0.07, 0, 520);
        noise(0.12, 0.03, 'highpass', 2400);
        break;
      case 'slash':
        noise(0.2, 0.16, 'highpass', 1600);
        tone(1400, 0.12, 'sawtooth', 0.045, 0, 300);
        break;
      case 'hit':
        tone(130, 0.28, 'sine', 0.3, 0, 46);
        noise(0.18, 0.16, 'lowpass', 900);
        break;
      case 'block':
        tone(1500, 0.2, 'triangle', 0.1);
        tone(2150, 0.16, 'sine', 0.06, 0.01);
        noise(0.1, 0.07, 'highpass', 3000);
        break;
      case 'charge':
        tone(180, 0.55, 'sawtooth', 0.06, 0, 760);
        tone(360, 0.5, 'sine', 0.05, 0.05, 980);
        break;
      case 'fizzle':
        tone(220, 0.25, 'square', 0.035, 0, 90);
        noise(0.12, 0.04, 'lowpass', 700);
        break;
      case 'reveal':
        tone(90, 0.35, 'sine', 0.22, 0, 50);
        noise(0.28, 0.06, 'lowpass', 500);
        break;
      case 'reselect':
        tone(420, 0.12, 'triangle', 0.07);
        tone(300, 0.18, 'triangle', 0.07, 0.1);
        break;
      case 'win':
        [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) {
          tone(f, 0.6, 'triangle', 0.11, i * 0.09);
        });
        tone(261.63, 1.1, 'sine', 0.1, 0, 240);
        break;
      case 'lose':
        [392, 329.63, 261.63, 196].forEach(function (f, i) {
          tone(f, 0.5, 'sine', 0.1, i * 0.11);
        });
        break;
      case 'pause':
        tone(500, 0.09, 'sine', 0.06);
        tone(380, 0.12, 'sine', 0.05, 0.06);
        break;
      case 'tick':
        tone(1050, 0.05, 'sine', 0.045);
        break;
      default:
        break;
    }
  }

  return {
    play: play,
    unlock: ensure,
    setEnabled: function (v) { enabled = !!v; },
    isEnabled: function () { return enabled; }
  };
}());
