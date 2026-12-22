import type { AudioFeelSettings, WeaponId } from '../sim/types';

function sliderGain(v: number): number {
  const c = Math.max(0, Math.min(1, v));
  return c <= 0 ? 0 : c * c;
}

export class FuryAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineAmp: GainNode | null = null;

  private settings: AudioFeelSettings = {
    masterVol: 0.72,
    engineVol: 0.65,
    sfxVol: 0.85,
    shakeStrength: 0.85,
    reduceFlash: false,
  };
  private tabHidden = false;
  private userMuted = false;

  public isMuted(): boolean {
    return this.userMuted;
  }

  public toggleMute(): boolean {
    this.userMuted = !this.userMuted;
    this.applyVolumes();
    return this.userMuted;
  }

  public unlock(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -8;
      comp.ratio.value = 6;
      comp.connect(this.ctx.destination);

      this.masterGain = this.ctx.createGain();
      this.engineGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.engineGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(comp);

      const len = Math.floor(this.ctx.sampleRate * 1.4);
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

      this.engineFilter = this.ctx.createBiquadFilter();
      this.engineFilter.type = 'lowpass';
      this.engineFilter.frequency.value = 420;
      this.engineFilter.Q.value = 3.2;

      this.engineAmp = this.ctx.createGain();
      this.engineAmp.gain.value = 0;

      this.oscMain = this.ctx.createOscillator();
      this.oscMain.type = 'sawtooth';
      this.oscMain.frequency.value = 95;

      this.oscSub = this.ctx.createOscillator();
      this.oscSub.type = 'triangle';
      this.oscSub.frequency.value = 47.5;

      const subGain = this.ctx.createGain();
      subGain.gain.value = 0.65;
      this.oscMain.connect(this.engineFilter);
      this.oscSub.connect(subGain);
      subGain.connect(this.engineFilter);
      this.engineFilter.connect(this.engineAmp);
      this.engineAmp.connect(this.engineGain);

      this.oscMain.start();
      this.oscSub.start();
      this.applyVolumes();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  public applySettings(settings: AudioFeelSettings): void {
    this.settings = { ...settings };
    this.applyVolumes();
  }

  public setTabHidden(hidden: boolean): void {
    this.tabHidden = hidden;
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx || !this.masterGain || !this.engineGain || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const muted = this.tabHidden || this.userMuted;
    this.masterGain.gain.setTargetAtTime(muted ? 0 : sliderGain(this.settings.masterVol), now, 0.025);
    this.engineGain.gain.setTargetAtTime(sliderGain(this.settings.engineVol) * 0.24, now, 0.03);
    this.sfxGain.gain.setTargetAtTime(sliderGain(this.settings.sfxVol) * 0.78, now, 0.02);
  }

  public updateEngine(active: boolean, rpm01: number, gear: number, nitro: boolean): void {
    if (!this.ctx || !this.oscMain || !this.oscSub || !this.engineFilter || !this.engineAmp) return;
    const now = this.ctx.currentTime;
    if (!active) {
      this.engineAmp.gain.setTargetAtTime(0, now, 0.08);
      return;
    }
    const baseHz = 78 + gear * 14 + rpm01 * 155 + (nitro ? 58 : 0);
    this.oscMain.frequency.setTargetAtTime(baseHz, now, 0.045);
    this.oscSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.045);
    this.engineFilter.frequency.setTargetAtTime(340 + rpm01 * 1150 + (nitro ? 780 : 0), now, 0.05);
    this.engineAmp.gain.setTargetAtTime(nitro ? 0.95 : 0.45 + rpm01 * 0.34, now, 0.06);
  }

  public playSwing(weaponId: WeaponId): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(weaponId === 'chain' ? 1900 : 950, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.16);
    filter.Q.value = 2.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.2);
  }

  public playMeleeHit(weaponId: WeaponId, isKnockout: boolean): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;

    // Punchy bone/body thud
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = weaponId === 'pipe' || weaponId === 'chain' ? 'square' : 'triangle';
    const startHz = weaponId === 'pipe' || weaponId === 'chain' ? 420 : weaponId === 'baton' ? 680 : 190;
    osc.frequency.setValueAtTime(startHz, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + (isKnockout ? 0.28 : 0.15));
    og.gain.setValueAtTime(isKnockout ? 0.65 : 0.44, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + (isKnockout ? 0.32 : 0.18));
    osc.connect(og);
    og.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.35);

    // Metallic crunch burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = weaponId === 'chain' || weaponId === 'pipe' ? 1400 : 500;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(isKnockout ? 0.65 : 0.38, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.18);
  }

  public playCountdown(go: boolean): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(go ? 880 : 440, now);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (go ? 0.42 : 0.2));
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.45);
  }

  public playCrash(): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1750, now);
    f.frequency.exponentialRampToValueAtTime(160, now + 0.6);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.75, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.68);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.72);
  }

  public playGearShift(): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 580;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.26, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.08);
  }

  public playNitroStart(): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(240, now);
    f.frequency.exponentialRampToValueAtTime(1650, now + 0.3);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.42, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.5);
  }

  public playPickup(): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(1040, now + 0.16);
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  public playBoost(): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.26);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  public playExplosion(): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.45);
    og.gain.setValueAtTime(0.75, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    osc.connect(og);
    og.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.52);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1100, now);
    f.frequency.exponentialRampToValueAtTime(120, now + 0.55);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.8, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.65);
  }
}
