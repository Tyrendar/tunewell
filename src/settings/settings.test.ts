import { describe, expect, it } from "vitest";
import type { RepeatMode } from "../queue/queue";
import { applyStartupSettings, rememberQueueModes } from "./startup";
import { createSettingsStore, type Settings, type SettingsBackend } from "./settingsStore";
import { resolveTheme } from "./theme";

const DEFAULTS: Settings = {
  minimizeToTray: false, notifyOnSongChange: true, startMinimized: false, theme: "dark", defaultVolume: 80,
  shuffleOnStart: "off", repeatOnStart: "off", skipSponsors: true, lastShuffle: false, lastRepeat: "off",
};

describe("settings store", () => {
  it("loads, and changes show at once", async () => {
    let saved = { ...DEFAULTS };
    const backend: SettingsBackend = {
      getAll: async () => saved,
      set: async (name, value) => (saved = { ...saved, [name]: value }),
    };
    const store = createSettingsStore(backend);
    await store.load();
    const pending = store.set("theme", "light");
    expect(store.get()!.theme).toBe("light"); // before the backend answers
    await pending;
    expect(saved.theme).toBe("light");
  });

  it("a rejected change is reverted and the error passed on", async () => {
    const backend: SettingsBackend = {
      getAll: async () => DEFAULTS,
      set: async () => {
        throw new Error("value out of range");
      },
    };
    const store = createSettingsStore(backend);
    await store.load();
    await expect(store.set("defaultVolume", 140)).rejects.toThrow("out of range");
    expect(store.get()!.defaultVolume).toBe(80);
  });
});

describe("theme", () => {
  it("resolves Match Windows from the system preference", () => {
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
  });
});

function fakeQueue(shuffle = false, repeat: RepeatMode = "off") {
  let state = { shuffle, repeat };
  const listeners: (() => void)[] = [];
  const set = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  return {
    getState: () => state,
    subscribe: (l: () => void) => (listeners.push(l), () => {}),
    setShuffle: (on: boolean) => set({ shuffle: on }),
    setRepeat: (mode: RepeatMode) => set({ repeat: mode }),
  };
}

describe("startup settings", () => {
  it("sets the volume; shuffle and repeat stay off unless 'remember' is chosen", () => {
    const volumes: number[] = [];
    const queue = fakeQueue();
    applyStartupSettings({ ...DEFAULTS, defaultVolume: 35, lastShuffle: true, lastRepeat: "track" }, {
      player: { setVolume: async (v) => void volumes.push(v) },
      queue,
    });
    expect(volumes).toEqual([0.35]);
    expect(queue.getState()).toEqual({ shuffle: false, repeat: "off" });
  });

  it("'Off' also switches off a shuffle/repeat restored with the queue", () => {
    const queue = fakeQueue(true, "track");
    applyStartupSettings(DEFAULTS, { player: { setVolume: async () => {} }, queue });
    expect(queue.getState()).toEqual({ shuffle: false, repeat: "off" });
  });

  it("'remember' restores the last shuffle and repeat", () => {
    const queue = fakeQueue();
    applyStartupSettings(
      { ...DEFAULTS, shuffleOnStart: "remember", repeatOnStart: "remember", lastShuffle: true, lastRepeat: "queue" },
      { player: { setVolume: async () => {} }, queue },
    );
    expect(queue.getState()).toEqual({ shuffle: true, repeat: "queue" });
  });

  it("changes to shuffle and repeat are saved for next time, only when they change", () => {
    const queue = fakeQueue();
    const saved: string[] = [];
    rememberQueueModes(queue, (name, value) => saved.push(`${name}=${value}`));
    queue.setShuffle(true);
    queue.setRepeat("track");
    queue.setRepeat("track");
    expect(saved).toEqual(["lastShuffle=true", "lastRepeat=track"]);
  });
});
