import { FX_OFF, type FxConfig } from "./dspEngine";

/**
 * The effects settings the player's sound goes through (equalizer, loudness gain, limiter),
 * handed to Android's audio processor (EqProcessor.kt). Only this app's sound is processed,
 * never the system's. Windows has no effects: its output ignores them.
 */

export type FxOutput = (config: FxConfig) => unknown;

/** Nothing to do: the sound passes untouched. */
export const isFxOff = (c: FxConfig) => !c.eqEnabled && c.gainDb === 0 && !c.limiter;

let config: FxConfig = FX_OFF;
let output: FxOutput | null = null;
const listeners = new Set<() => void>();

const send = () => {
  if (!output) return;
  try {
    void Promise.resolve(output(config)).catch((e) => console.warn("Couldn't apply the audio effects:", e));
  } catch (e) {
    console.warn("Couldn't apply the audio effects:", e);
  }
};

export const audioFx = {
  get: () => config,
  set(next: FxConfig) {
    config = next;
    send();
    listeners.forEach((l) => l());
  },
  /** Where the settings go (once, at startup); gets the current ones at once. */
  connect(to: FxOutput) {
    output = to;
    send();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
