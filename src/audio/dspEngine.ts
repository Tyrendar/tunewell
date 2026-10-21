import { coefficients, LIMITS, type Band, type BandChannel, type BandType } from "./eq";

/**
 * The audio processing itself, sample by sample: the reference for Android's engine
 * (EqEngine.kt), which runs the same steps and is checked against the test vectors this
 * one produces (contracts/dsp_vectors.json).
 *
 * Signal order, in floating point:
 *   gain (loudness normalization + EQ preamp) → EQ bands → safety limiter → output
 * Gains and filters are linear, so their order doesn't change the sound; clipping can only
 * happen when the floats become the output format, so the limiter (the only non-linear step)
 * is last. The master volume is applied after all of this, by the player.
 *
 * Settings never jump: gains, frequencies and Q glide over RAMP_MS, and a band being added,
 * removed, switched on or off, or changing type fades in or out. Nothing is allocated while
 * processing.
 */

/** Effects settings, as the UI sends them to the engines. */
export interface FxConfig {
  eqEnabled: boolean;
  preampDb: number;
  bands: Band[];
  /** Loudness normalization's gain for the playing song (0: none). */
  gainDb: number;
  /** Keep peaks under the ceiling (on whenever any processing is). */
  limiter: boolean;
  ceilingDb: number;
}

export const FX_OFF: FxConfig = { eqEnabled: false, preampDb: 0, bands: [], gainDb: 0, limiter: false, ceilingDb: -1 };

export const RAMP_MS = 30;
/** Filter settings are recalculated this often while they glide (samples). */
export const SUB_BLOCK = 32;
export const LOOKAHEAD_MS = 5;
export const RELEASE_MS = 150;
/** Bands plus room for removed ones that are still fading out. */
const SLOTS = LIMITS.bands * 2;

const dbToGain = (db: number) => Math.pow(10, db / 20);

class Slot {
  id: string | null = null;
  type: BandType = "peaking";
  channel: BandChannel = "both";
  // Current and target settings (frequency as its logarithm, so it glides evenly by ear).
  logF = 0; gainDb = 0; q = 1;
  tLogF = 0; tGainDb = 0; tQ = 1;
  dLogF = 0; dGainDb = 0; dQ = 0;
  /** Sub-blocks left in the settings' glide. */
  blocksLeft = 0;
  /** Type or channel waits for the band to fade out. */
  pType: BandType | null = null;
  pChannel: BandChannel | null = null;
  removing = false;
  // Dry/wet mix: how much of the band is heard.
  mix = 0; mixTarget = 0; mixStep = 0; mixLeft = 0;
  /** The mix the band should have once any pending change is applied. */
  want = 0;
  a1 = 0; a2 = 0; a3 = 0; m0 = 1; m1 = 0; m2 = 0;
  state: Float64Array;

  constructor(channels: number) {
    this.state = new Float64Array(channels * 2);
  }
}

export interface DspEngine {
  readonly sampleRate: number;
  readonly channels: number;
  /** Frames the limiter delays the sound by. */
  readonly latencyFrames: number;
  /** New settings; `snap` applies them at once (nothing is playing yet). */
  setConfig(config: FxConfig, snap?: boolean): void;
  /** Processes interleaved samples in place. */
  process(buf: Float32Array, frames: number): void;
  /** Forgets the sound so far (a seek or a new song) and applies the settings at once. */
  reset(): void;
}

export function createDspEngine(sampleRate: number, channels: number): DspEngine {
  const rampSamples = Math.max(1, Math.round((RAMP_MS * sampleRate) / 1000));
  const rampBlocks = Math.max(1, Math.ceil(rampSamples / SUB_BLOCK));
  const slots = Array.from({ length: SLOTS }, () => new Slot(channels));
  const frame = new Float64Array(channels);

  let eqEnabled = false;
  let gain = 1, gainTarget = 1, gainStep = 0, gainLeft = 0;

  // Limiter: the gain each sample needs (r), held at its minimum over the lookahead window,
  // then averaged over the same window, applied to the sound delayed by window - 1. The
  // average of values each at most the needed gain is at most the needed gain, so every
  // sample comes out under the ceiling, and the gain changes smoothly over the window.
  const window = Math.max(1, Math.round((LOOKAHEAD_MS * sampleRate) / 1000));
  const delayFrames = window - 1;
  const release = 1 - Math.exp(-1 / ((RELEASE_MS / 1000) * sampleRate));
  let limiterOn = false;
  let ceiling = 1;
  let r = 1;
  const dqVal = new Float64Array(window + 1);
  const dqAt = new Float64Array(window + 1);
  let dqFront = 0, dqCount = 0;
  const box = new Float64Array(window);
  let boxSum = window, boxAt = 0;
  const delay = new Float32Array(Math.max(1, delayFrames) * channels);
  let delayAt = 0;
  let t = 0;

  const computeCoefficients = (s: Slot) => {
    const c = coefficients(s.type, Math.exp(s.logF), s.gainDb, s.q, sampleRate);
    s.a1 = c.a1; s.a2 = c.a2; s.a3 = c.a3; s.m0 = c.m0; s.m1 = c.m1; s.m2 = c.m2;
  };

  const fadeTo = (s: Slot, target: number, snap: boolean) => {
    if (snap) {
      s.mix = s.mixTarget = target;
      s.mixLeft = 0;
      return;
    }
    if (s.mix === target && s.mixLeft === 0) return;
    if (s.mix === 0 && target > 0) s.state.fill(0); // its sound so far is stale
    s.mixTarget = target;
    s.mixStep = (target - s.mix) / rampSamples;
    s.mixLeft = rampSamples;
  };

  /** Settings take their targets now (a new band, a pending type, or a snap). */
  const settle = (s: Slot) => {
    s.logF = s.tLogF; s.gainDb = s.tGainDb; s.q = s.tQ;
    s.blocksLeft = 0;
    computeCoefficients(s);
  };

  /** A band faded out completely: apply what waited for that. */
  const afterFadeOut = (s: Slot, snap: boolean) => {
    if (s.removing) {
      s.id = null;
      s.removing = false;
      return;
    }
    if (s.pType !== null || s.pChannel !== null) {
      if (s.pType !== null) s.type = s.pType;
      if (s.pChannel !== null) s.channel = s.pChannel;
      s.pType = s.pChannel = null;
      settle(s);
      s.state.fill(0);
      fadeTo(s, s.want, snap);
    }
  };

  const setConfig = (config: FxConfig, snap = false) => {
    eqEnabled = config.eqEnabled;
    const bands = config.bands.slice(0, LIMITS.bands);
    for (const s of slots) {
      if (s.id === null) continue;
      if (!bands.some((b) => b.id === s.id)) {
        s.removing = true;
        s.want = 0;
        fadeTo(s, 0, snap);
      }
    }
    for (const b of bands) {
      const want = eqEnabled && b.enabled ? 1 : 0;
      let s = slots.find((x) => x.id === b.id && !x.removing);
      const tLogF = Math.log(Math.max(1, b.freq));
      if (!s) {
        s = slots.find((x) => x.id === null);
        if (!s) continue; // more bands than slots while many fade out: picked up next change
        s.id = b.id;
        s.type = b.type;
        s.channel = b.channel;
        s.pType = s.pChannel = null;
        s.tLogF = tLogF; s.tGainDb = b.gainDb; s.tQ = b.q;
        settle(s);
        s.state.fill(0);
        s.mix = s.mixTarget = 0;
        s.mixLeft = 0;
        s.want = want;
        fadeTo(s, want, snap);
        continue;
      }
      s.want = want;
      const changed = s.tLogF !== tLogF || s.tGainDb !== b.gainDb || s.tQ !== b.q;
      s.tLogF = tLogF; s.tGainDb = b.gainDb; s.tQ = b.q;
      if (b.type !== s.type || b.channel !== s.channel) {
        // A different filter can't glide from the old one: fade out, switch, fade in.
        s.pType = b.type;
        s.pChannel = b.channel;
        fadeTo(s, 0, snap);
      } else {
        s.pType = s.pChannel = null;
        if (changed) {
          if (snap || s.mix === 0) settle(s);
          else {
            s.dLogF = (s.tLogF - s.logF) / rampBlocks;
            s.dGainDb = (s.tGainDb - s.gainDb) / rampBlocks;
            s.dQ = (s.tQ - s.q) / rampBlocks;
            s.blocksLeft = rampBlocks;
          }
        }
        fadeTo(s, want, snap);
      }
    }
    if (snap) for (const s of slots) if (s.id !== null && s.mix === 0) afterFadeOut(s, true);

    const target = dbToGain((eqEnabled ? config.preampDb : 0) + config.gainDb);
    if (snap) {
      gain = gainTarget = target;
      gainLeft = 0;
    } else if (target !== gainTarget) {
      gainTarget = target;
      gainStep = (target - gain) / rampSamples;
      gainLeft = rampSamples;
    }
    limiterOn = config.limiter;
    ceiling = dbToGain(Math.min(0, config.ceilingDb));
  };

  const reset = () => {
    for (const s of slots) s.state.fill(0);
    r = 1;
    dqFront = dqCount = 0;
    box.fill(1);
    boxSum = window;
    boxAt = 0;
    delay.fill(0);
    delayAt = 0;
    // Glides in progress finish at once.
    gain = gainTarget;
    gainLeft = 0;
    for (const s of slots) {
      if (s.id === null) continue;
      if (s.blocksLeft > 0) settle(s);
      s.mix = s.mixTarget;
      s.mixLeft = 0;
      if (s.mix === 0) afterFadeOut(s, true);
    }
  };

  const process = (buf: Float32Array, frames: number) => {
    for (let start = 0; start < frames; start += SUB_BLOCK) {
      const n = Math.min(SUB_BLOCK, frames - start);
      for (const s of slots) {
        if (s.id === null) continue;
        if (s.blocksLeft > 0) {
          s.logF += s.dLogF; s.gainDb += s.dGainDb; s.q += s.dQ;
          if (--s.blocksLeft === 0) {
            s.logF = s.tLogF; s.gainDb = s.tGainDb; s.q = s.tQ;
          }
          computeCoefficients(s);
        }
        if (s.mix === 0 && s.mixLeft === 0) afterFadeOut(s, false);
      }
      for (let i = 0; i < n; i++) {
        const base = (start + i) * channels;
        if (gainLeft > 0) {
          gain += gainStep;
          if (--gainLeft === 0) gain = gainTarget;
        }
        for (let ch = 0; ch < channels; ch++) frame[ch] = buf[base + ch] * gain;

        for (const s of slots) {
          if (s.id === null) continue;
          if (s.mixLeft > 0) {
            s.mix += s.mixStep;
            if (--s.mixLeft === 0) s.mix = s.mixTarget;
          }
          const mix = s.mix;
          if (mix === 0) continue;
          for (let ch = 0; ch < channels; ch++) {
            if (s.channel === "left" ? ch !== 0 : s.channel === "right" ? ch !== 1 : false) continue;
            const v0 = frame[ch];
            const st = s.state;
            const ic1 = st[ch * 2], ic2 = st[ch * 2 + 1];
            const v3 = v0 - ic2;
            const v1 = s.a1 * ic1 + s.a2 * v3;
            const v2 = ic2 + s.a2 * ic1 + s.a3 * v3;
            st[ch * 2] = 2 * v1 - ic1;
            st[ch * 2 + 1] = 2 * v2 - ic2;
            const y = s.m0 * v0 + s.m1 * v1 + s.m2 * v2;
            frame[ch] = mix === 1 ? y : v0 + mix * (y - v0);
          }
        }

        // Limiter.
        let peak = 0;
        for (let ch = 0; ch < channels; ch++) peak = Math.max(peak, Math.abs(frame[ch]));
        const need = limiterOn && peak > ceiling ? ceiling / peak : 1;
        r = need < r ? need : r + (need - r) * release;
        while (dqCount > 0 && dqVal[(dqFront + dqCount - 1) % dqVal.length] >= r) dqCount--;
        const back = (dqFront + dqCount) % dqVal.length;
        dqVal[back] = r;
        dqAt[back] = t;
        dqCount++;
        while (dqAt[dqFront] <= t - window) {
          dqFront = (dqFront + 1) % dqVal.length;
          dqCount--;
        }
        const hold = dqVal[dqFront];
        boxSum += hold - box[boxAt];
        box[boxAt] = hold;
        boxAt = (boxAt + 1) % window;
        const g = boxSum / window;
        t++;

        const lim = limiterOn ? ceiling : 1;
        for (let ch = 0; ch < channels; ch++) {
          let out: number;
          if (delayFrames > 0) {
            const at = delayAt * channels + ch;
            out = delay[at];
            delay[at] = frame[ch];
          } else out = frame[ch];
          const v = g === 1 ? out : out * g;
          buf[base + ch] = v > lim ? lim : v < -lim ? -lim : v;
        }
        if (delayFrames > 0) delayAt = (delayAt + 1) % delayFrames;
      }
    }
  };

  reset();
  return { sampleRate, channels, latencyFrames: delayFrames, setConfig, process, reset };
}
