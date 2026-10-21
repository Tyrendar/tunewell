// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
const { skipTarget } = await import("./usePlayer");

const track = { source: "youtube", sourceId: "a", title: "A", artist: null, album: null, durationMs: null, artworkUrl: null, sourceUrl: null };
const at = (positionSec: number, status: "playing" | "ready" | "loading" = "playing") => ({ track, status, positionSec, durationSec: 200 });

describe("10 seconds back / forward", () => {
  it("moves by the amount, staying inside the song", () => {
    expect(skipTarget(at(50), 10)).toBe(60);
    expect(skipTarget(at(50), -10)).toBe(40);
    expect(skipTarget(at(4), -10)).toBe(0);
    expect(skipTarget(at(195), 10)).toBe(199.5); // the song still ends by itself
    expect(skipTarget(at(50, "ready"), 10)).toBe(60); // paused
  });

  it("does nothing while a song loads or with nothing playing", () => {
    expect(skipTarget(at(50, "loading"), 10)).toBeNull();
    expect(skipTarget({ ...at(50), track: null }, 10)).toBeNull();
  });
});
