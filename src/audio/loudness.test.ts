import { describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../sources/types";
import { FX_OFF } from "./dspEngine";
import { withLoudness } from "./audioFx";
import { connectAudioOptions } from "./connectAudioOptions";
import { createAudioOptions } from "./audioOptions";
import { createLoudness, gainFor } from "./loudness";
import { silentEnd } from "../player/nativeMedia";
import { networkPolicy } from "./networkPolicy";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const song = (id: string): SourceTrack => ({ source: "youtube", sourceId: id, title: id, artist: "A", album: null, durationMs: null, artworkUrl: null, sourceUrl: null });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("loudness gain", () => {
  it("brings songs to YouTube's reference level: loud ones down, quiet ones up a little", () => {
    expect(gainFor(3.48)).toBe(-3.48); // loud metal
    expect(gainFor(-12.62)).toBe(6); // quiet piano: at most 6 dB up
    expect(gainFor(20)).toBe(-12); // at most 12 dB down
    expect(gainFor(null)).toBe(0);
  });

  it("adds to the equalizer's gain, and a boost turns the limiter on", () => {
    expect(withLoudness(FX_OFF, 0)).toBe(FX_OFF);
    expect(withLoudness(FX_OFF, -3)).toMatchObject({ gainDb: -3, limiter: false });
    expect(withLoudness(FX_OFF, 4)).toMatchObject({ gainDb: 4, limiter: true });
  });

  it("is looked up once per song and kept", async () => {
    let saved: Record<string, number> | null = null;
    const lookup = vi.fn(async (t: SourceTrack) => (t.sourceId === "loud" ? 3 : null));
    const store = createLoudness({ loadSaved: async () => ({ "youtube:old": -2 }), save: async (v) => void (saved = v), lookup });
    expect(await store.of(song("old"))).toBe(-2);
    expect(await store.of(song("loud"))).toBe(3);
    expect(await store.of(song("loud"))).toBe(3);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(await store.of(song("none"))).toBeNull();
    expect(store.known(song("loud"))).toBe(3);
    await new Promise((r) => setTimeout(r, 2100));
    expect(saved).toEqual({ "youtube:old": -2, "youtube:loud": 3 });
  });
});

describe("audio options applied to what plays", () => {
  function setup(saved: unknown = null, startMetered = false) {
    let current: SourceTrack | null = null;
    const listeners = new Set<() => void>();
    const gains: number[] = [];
    const trims: boolean[] = [];
    const qualities: string[] = [];
    let networkListener: (m: boolean) => void = () => {};
    const options = createAudioOptions({ loadSaved: async () => saved, save: async () => {} });
    const loud = createLoudness({ loadSaved: async () => ({}), save: async () => {}, lookup: async (t) => (t.sourceId === "loud" ? 4 : -2) });
    connectAudioOptions(
      {
        current: () => current, subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)), trim: (on) => void trims.push(on),
        quality: (q) => void qualities.push(q), metered: async () => startMetered, onMeteredChange: (l) => void (networkListener = l),
      },
      { audioFx: { setLoudness: (db: number) => gains.push(db) } as never, audioOptions: options, loudness: loud },
    );
    const play = (t: SourceTrack | null) => {
      current = t;
      listeners.forEach((l) => l());
    };
    return { play, gains, trims, options, qualities, network: (m: boolean) => networkListener(m) };
  }

  it("each song gets its gain as it starts; off, none", async () => {
    const { play, gains, options } = setup();
    await flush();
    play(song("loud"));
    await flush();
    expect(gains.at(-1)).toBe(-4);
    play(song("quiet"));
    await flush();
    expect(gains.at(-1)).toBe(2);
    await options.change({ normalizeLoudness: false });
    expect(gains.at(-1)).toBe(0);
  });

  it("Trim silence goes to the player as set, and when changed", async () => {
    const { trims, options } = setup({ normalizeLoudness: true, trimSilence: true });
    await flush();
    expect(trims.at(-1)).toBe(true);
    await options.change({ trimSilence: false });
    expect(trims.at(-1)).toBe(false);
  });

  it("audio quality per network: Wi-Fi's quality, mobile data's, and data saver's low on mobile data", async () => {
    const { qualities, options, network } = setup({ qualityWifi: "high", qualityMobile: "normal", dataSaver: false });
    await flush();
    expect(qualities.at(-1)).toBe("high");
    network(true);
    expect(qualities.at(-1)).toBe("normal");
    expect(networkPolicy.savingData()).toBe(false);
    await options.change({ dataSaver: true });
    expect(qualities.at(-1)).toBe("low");
    expect(networkPolicy.savingData()).toBe(true); // no fetching ahead
    network(false);
    expect(qualities.at(-1)).toBe("high");
    expect(networkPolicy.savingData()).toBe(false);
    const sent = qualities.length;
    network(false);
    expect(qualities).toHaveLength(sent); // unchanged: not sent again
  });
});

describe("a song's silent end", () => {
  it("counts after 2 s of silence near the end, never mid-song or in the last moment", () => {
    expect(silentEnd(200, 220, 2500)).toBe(true);
    expect(silentEnd(100, 220, 5000)).toBe(false); // a pause mid-song
    expect(silentEnd(200, 220, 1000)).toBe(false); // not long enough yet
    expect(silentEnd(219, 220, 5000)).toBe(false); // ending anyway
    expect(silentEnd(520, 600, 3000)).toBe(true); // a long song: its last 15%
    expect(silentEnd(500, 600, 3000)).toBe(false);
  });
});


describe("auto-resume", () => {
  it("carries on when a device connects, if turned on for its kind; not when playing or empty", async () => {
    const { connectAutoResume } = await import("./autoResume");
    let listener: (k: "wired" | "bluetooth") => void = () => {};
    let state = { track: {} as unknown, status: "ready" };
    const play = vi.fn(async () => {});
    let opts = { resumeOnWired: false, resumeOnBluetooth: true } as never;
    connectAutoResume((l) => void (listener = l), () => opts, { getState: () => state, play }, (fn) => fn());
    listener("wired");
    expect(play).not.toHaveBeenCalled();
    listener("bluetooth");
    expect(play).toHaveBeenCalledTimes(1);
    state = { track: {}, status: "playing" };
    listener("bluetooth");
    state = { track: null, status: "idle" };
    listener("bluetooth");
    expect(play).toHaveBeenCalledTimes(1);
    opts = { resumeOnWired: true, resumeOnBluetooth: false } as never;
    state = { track: {}, status: "ready" };
    listener("wired");
    expect(play).toHaveBeenCalledTimes(2);
  });
});
