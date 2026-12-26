/**
 * Procedural Web Audio synthesizer for tactile sticker sounds:
 * - Peel crackle & continuous adhesive rasp (modulated by speed, tack, gloss)
 * - Detach suction pop
 * - Snap-back / landing tap
 * - Air bubble escape puff
 */
export class StickerAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.55;
    this.noiseBuffer = null;

    // Continuous peel rasp nodes
    this.raspSource = null;
    this.raspFilter = null;
    this.raspGain = null;
    this.lastCrackleTime = 0;
  }

  unlock() {
    if (!this.enabled) return;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this._buildNoiseBuffer();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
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
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.0001;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start();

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
    const normSpeed = Math.min(1, speedPxPerSec / 650);
    const targetGain = normSpeed > 0.025
      ? normSpeed * (0.04 + 0.08 * tack) * this.volume
      : 0.0001;

    // Vinyl/foil have higher crisp frequency; paper has warmer lower fibrous rasp
    const baseFreq = 900 + gloss * 1900 + normSpeed * 1100;
    this.raspFilter.frequency.setTargetAtTime(baseFreq, now, 0.025);
    this.raspGain.gain.setTargetAtTime(targetGain, now, 0.02);

    // Micro adhesive crackle clicks while peeling
    const interval = Math.max(0.018, 0.095 - normSpeed * 0.07);
    if (normSpeed > 0.05 && now - this.lastCrackleTime > interval) {
      this.lastCrackleTime = now;
      this._playCrackle(normSpeed, gloss, tack);
    }
  }

  stopPeel() {
    if (!this.ctx || !this.raspGain) return;
    this.raspGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.03);
  }

  _playCrackle(intensity, gloss, tack) {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1600 + gloss * 2400 + Math.random() * 1400;

    const gain = this.ctx.createGain();
    const peak = (0.02 + 0.06 * intensity * (0.4 + 0.6 * tack)) * this.volume;
    gain.gain.setValueAtTime(peak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.016 + Math.random() * 0.012);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now, Math.random() * 1.5, 0.04);
  }

  playPop(pitch = 1.0) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(190 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(480 * pitch, now + 0.045);
    osc.frequency.exponentialRampToValueAtTime(120 * pitch, now + 0.095);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14 * this.volume, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playTap(strength = 0.7, gloss = 0.6) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    const startF = 115 + gloss * 75;
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.07);

    gain.gain.setValueAtTime(0.16 * strength * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  playPuff() {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(750, now + 0.075);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.09 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now, Math.random(), 0.09);
  }

  updateSqueegee(speed) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastCrackleTime < 0.055) return;
    this.lastCrackleTime = now;

    const norm = Math.min(1, speed / 480);
    if (norm < 0.06) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(520 + norm * 680, now);
    filter.Q.value = 3.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.032 * norm * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now, Math.random() * 1.4, 0.06);
  }

  /**
   * Realistic multi-burst fibrous paper rip sound.
   */
  playTear() {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Main fibrous rip sweep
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
    gain.gain.linearRampToValueAtTime(0.24 * this.volume, now + 0.015);
    gain.gain.setValueAtTime(0.18 * this.volume, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now, Math.random() * 0.8, 0.26);

    // Crisp micro-fibre snaps during the rip
    for (let i = 0; i < 4; i++) {
      const t = now + i * 0.032 + Math.random() * 0.012;
      const snap = this.ctx.createBufferSource();
      snap.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2600 + Math.random() * 1800;
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.11 * this.volume, t);
      sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
      snap.connect(hp);
      hp.connect(sg);
      sg.connect(this.ctx.destination);
      snap.start(t, Math.random() * 1.4, 0.03);
    }
  }
}
