import { describe, expect, it } from "vitest";
import { createMetadataSettings, METADATA_DEFAULTS, parseMetadataSettings } from "./settings";

const KEY = "0123456789abcdef0123456789abcdef";

describe("music info settings", () => {
  it("on by default with no key; a malformed key is never kept", () => {
    expect(parseMetadataSettings(null)).toEqual(METADATA_DEFAULTS);
    expect(parseMetadataSettings({ lastfmKey: "not a key", enabled: false })).toEqual({ enabled: false, lastfmKey: null, lastfmKeyRejected: false });
    expect(parseMetadataSettings({ lastfmKey: ` ${KEY} ` }).lastfmKey).toBe(KEY);
  });

  it("a key Last.fm turned down gets a fresh chance once you enter another", async () => {
    const saved: unknown[] = [];
    const s = createMetadataSettings({ loadSaved: async () => ({ lastfmKey: KEY }), save: async (v) => void saved.push(v) });
    await s.load();
    await s.set({ lastfmKeyRejected: true });
    expect(s.getState().lastfmKeyRejected).toBe(true);
    await s.set({ lastfmKey: "f".repeat(32) });
    expect(s.getState()).toMatchObject({ lastfmKey: "f".repeat(32), lastfmKeyRejected: false });
    expect(saved).toHaveLength(2);
  });
});
