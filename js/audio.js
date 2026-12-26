/**
 * Procedural Web Audio synthesizer for tactile sticker sounds:
 * - Immediate gesture unlock across desktop & iOS/Android Safari/Chrome
 *   (capture-phase touchstart/touchend/pointerdown/click/keydown + silent buffer pulse
 *    + iOS audioSession 'playback' + 'interrupted' state recovery)
 * - Master DynamicsCompressor + clear gain staging audible on phone & laptop speakers
 * - Peel crackle & continuous adhesive rasp, detach pop, landing tap, squeegee puff, paper tear
 */
export class StickerAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.enabled = true;
    this.volume = 0.65;
    this.noiseBuffer = null;

    this.raspSource = null;
    this.raspFilter = null;
    this.raspGain = null;
    this.lastCrackleTime = 0;
    this._unlocked = false;

    this._bindGlobalUnlock();
  }

  _bindGlobalUnlock() {
    if (typeof window === 'undefined') return;
    const onGesture = () => {
      if (!this.enabled) return;
      this.unlock();
    };
    const events = ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click', 'keydown'];
    for (const ev of events) {
      window.addEventListener(ev, onGesture, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.ctx && this.enabled) {
        if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
          this.ctx.resume().catch(() => {});
        }
      }
    });
  }

  _ensureContext() {
    if (this.ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;

    // Allow Web Audio playback on iOS 17+ Safari even when the hardware mute switch is on
    try {
      if (navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // ignore unsupported browsers
    }

    try {
      this.ctx = new AC();
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.12;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this._buildNoiseBuffer();
      return true;
    } catch {
      return false;
    }
  }

  _outputNode() {
    return this.compressor || (this.ctx ? this.ctx.destination : null);
  }

  unlock() {
    if (!this.enabled) return null;
    if (!this._ensureContext()) return null;

    // Play a 1-sample silent buffer synchronously inside the user gesture to wake iOS Safari mixer
    if (!this._unlocked && this.ctx) {
      try {
        const silent = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
        const src = this.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(this.ctx.destination);
        src.start(0);
        this._unlocked = true;
      } catch {
        // ignore
      }
    }

    // Eagerly spin up looping rasp node inside the user gesture so mobile never blocks it later
    this._ensureRasp();

    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      return this.ctx.resume().catch(() => {});
    }
    return Promise.resolve();
  }

  _withRunning(fn) {
    if (!this.enabled) return;
    if (!this._ensureContext()) return;
    if (this.ctx.state === 'running') {
      fn();
      return;
    }
    // If the context is still resuming on the very first tap, fire right as resume resolves!
    const p = this.unlock();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (this.enabled && this.ctx && this.ctx.state === 'running') {
          fn();
        }
      }).catch(() => {});
    }
  }

  _buildNoiseBuffer() {
    const sr = this.ctx.sampleRate;
    const len = sr * 2;
    const buf = this.ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  _ensureRasp() {
    if (!this.ctx || !this.noiseBuffer || this.raspSource) return;
    const out = this._outputNode();
    if (!out) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 2.0;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.0001;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(0);

    this.raspSource = src;
    this.raspFilter = filter;
    this.raspGain = gain;
  }

  /**
   * Modulate continuous peel rasp & trigger micro-crackles based on peel velocity.
   */
  updatePeel(speedPxPerSec, gloss, tack) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    this._ensureRasp();
    if (!this.raspGain) return;

    const now = this.ctx.currentTime;
    const normSpeed = Math.min(1, speedPxPerSec / 580);
    const targetGain = normSpeed > 0.02
      ? normSpeed * (0.11 + 0.18 * tack) * this.volume
      : 0.0001;

    // Vinyl/foil have higher crisp frequency; paper has warmer lower fibrous rasp
    const baseFreq = 950 + gloss * 1950 + normSpeed * 1100;
    this.raspFilter.frequency.setTargetAtTime(baseFreq, now, 0.022);
    this.raspGain.gain.setTargetAtTime(targetGain, now, 0.018);

    const interval = Math.max(0.018, 0.088 - normSpeed * 0.065);
    if (normSpeed > 0.04 && now - this.lastCrackleTime > interval) {
      this.lastCrackleTime = now;
      this._playCrackle(normSpeed, gloss, tack);
    }
  }

  stopPeel() {
    if (!this.ctx || !this.raspGain) return;
    this.raspGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.028);
  }

  _playCrackle(intensity, gloss, tack) {
    if (!this.ctx || !this.noiseBuffer) return;
    const out = this._outputNode();
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1500 + gloss * 2200 + Math.random() * 1400;

    const gain = this.ctx.createGain();
    const peak = (0.055 + 0.14 * intensity * (0.4 + 0.6 * tack)) * this.volume;
    gain.gain.setValueAtTime(peak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018 + Math.random() * 0.014);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(now, Math.random() * 1.5, 0.045);
  }

  playPop(pitch = 1.0) {
    this._withRunning(() => {
      const out = this._outputNode();
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(200 * pitch, now);
      osc.frequency.exponentialRampToValueAtTime(510 * pitch, now + 0.045);
      osc.frequency.exponentialRampToValueAtTime(125 * pitch, now + 0.10);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.28 * this.volume, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 0.125);
    });
  }

  playTap(strength = 0.7, gloss = 0.6) {
    this._withRunning(() => {
      const out = this._outputNode();
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'triangle';
      const startF = 125 + gloss * 80;
      osc.frequency.setValueAtTime(startF, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.072);

      gain.gain.setValueAtTime(0.32 * strength * this.volume, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.088);

      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 0.095);
    });
  }

  playPuff() {
    this._withRunning(() => {
      if (!this.noiseBuffer) return;
      const out = this._outputNode();
      const now = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2400, now);
      filter.frequency.exponentialRampToValueAtTime(720, now + 0.085);
      filter.Q.value = 1.5;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.22 * this.volume, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      src.start(now, Math.random(), 0.1);
    });
  }

  updateSqueegee(speed) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastCrackleTime < 0.05) return;
    this.lastCrackleTime = now;

    const norm = Math.min(1, speed / 420);
    if (norm < 0.05) return;

    const out = this._outputNode();
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(560 + norm * 720, now);
    filter.Q.value = 2.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.09 * norm * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(now, Math.random() * 1.4, 0.065);
  }

  /**
   * Realistic multi-burst fibrous paper rip sound.
   */
  playTear() {
    this._withRunning(() => {
      if (!this.noiseBuffer) return;
      const out = this._outputNode();
      const now = this.ctx.currentTime;

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1400, now);
      bp.frequency.exponentialRampToValueAtTime(3400, now + 0.09);
      bp.frequency.exponentialRampToValueAtTime(1100, now + 0.22);
      bp.Q.value = 1.4;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.45 * this.volume, now + 0.015);
      gain.gain.setValueAtTime(0.32 * this.volume, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(out);
      src.start(now, Math.random() * 0.8, 0.27);

      for (let i = 0; i < 4; i++) {
        const t = now + i * 0.032 + Math.random() * 0.012;
        const snap = this.ctx.createBufferSource();
        snap.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2600 + Math.random() * 1800;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.22 * this.volume, t);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.024);
        snap.connect(hp);
        hp.connect(sg);
        sg.connect(out);
        snap.start(t, Math.random() * 1.4, 0.035);
      }
    });
  }
}
