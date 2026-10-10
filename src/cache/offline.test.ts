import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../sources";

// The music service, scripted: which songs are downloaded and how many are still queued.
let downloaded: string[] = [];
let pending = 0;
const calls: [string, unknown][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: unknown) => {
    calls.push([command, args]);
    if (command === "cache_downloaded") return downloaded;
    if (command === "cache_download") return { pending: (pending = 2), done: 0, failed: 0 };
    if (command === "cache_downloads") {
      if ((args as { action: string }).action === "cancel") pending = 0;
      return { pending, done: 0, failed: 0 };
    }
    throw new Error(`unexpected ${command}`);
  }),
}));

const { offline, offlineKey } = await import("./offline");

const song = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: "A", album: null, durationMs: 1000, artworkUrl: null, sourceUrl: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  downloaded = [];
  pending = 0;
  calls.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("offline", () => {
  it("knows which songs are downloaded", async () => {
    downloaded = ["youtube-a"];
    await offline.refresh();
    expect(offline.getState().downloaded.has(offlineKey(song("a")))).toBe(true);
    expect(offline.getState().downloaded.has(offlineKey(song("b")))).toBe(false);
  });

  it("queues songs and follows the downloads until they're done", async () => {
    await offline.download([song("a"), song("b")]);
    expect(calls[0]).toEqual(["cache_download", { tracks: [song("a"), song("b")] }]);
    expect(offline.getState().queue.pending).toBe(2);
    expect([...offline.getState().requested]).toEqual(["youtube-a", "youtube-b"]);

    downloaded = ["youtube-a"];
    pending = 1;
    await vi.advanceTimersByTimeAsync(2000);
    expect(offline.getState().downloaded.has("youtube-a")).toBe(true);
    expect(offline.getState().queue.pending).toBe(1);

    downloaded = ["youtube-a", "youtube-b"];
    pending = 0;
    await vi.advanceTimersByTimeAsync(2000);
    expect(offline.getState().queue.pending).toBe(0);
    expect(offline.getState().requested.size).toBe(0);
    const polls = calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.length, "stops following once the queue is empty").toBe(polls);
  });

  it("cancel stops the queue and keeps what's downloaded", async () => {
    await offline.download([song("a"), song("b")]);
    downloaded = ["youtube-a"];
    await offline.cancel();
    expect(calls.some(([c, a]) => c === "cache_downloads" && (a as { action: string }).action === "cancel")).toBe(true);
    expect(offline.getState().queue.pending).toBe(0);
    expect(offline.getState().requested.size).toBe(0);
    expect(offline.getState().downloaded.has("youtube-a")).toBe(true);
  });
});
