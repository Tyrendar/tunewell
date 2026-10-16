import { describe, expect, it } from "vitest";
import { createRecentPlays, RECENT_MS } from "./recentPlays";

const song = (id: string) => ({ source: "youtube", sourceId: id, title: id, artist: null, album: null, durationMs: null, artworkUrl: null, sourceUrl: null });

describe("recent plays", () => {
  it("remembers the latest play from history and new plays, for a week", async () => {
    let now = RECENT_MS * 10;
    const recent = createRecentPlays(() => now);
    await recent.load(async () => [
      { startedAt: now - 1000, track: song("a") },
      { startedAt: now - 5000, track: song("a") },
      { startedAt: now - RECENT_MS - 1, track: song("old") },
    ]);
    recent.heard(song("b"), now - 10);
    expect(recent.lastHeard(song("a"))).toBe(now - 1000);
    expect(recent.lastHeard(song("b"))).toBe(now - 10);
    expect(recent.lastHeard(song("old"))).toBeUndefined();
    expect(recent.lastHeard(song("never"))).toBeUndefined();
    now += RECENT_MS;
    expect(recent.lastHeard(song("a"))).toBeUndefined();
  });

  it("history that can't be read leaves it empty", async () => {
    const recent = createRecentPlays();
    await recent.load(async () => Promise.reject(new Error("db")));
    expect(recent.lastHeard(song("a"))).toBeUndefined();
  });
});
