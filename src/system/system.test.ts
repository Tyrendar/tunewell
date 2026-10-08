// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { PlayerState } from "../player/types";
import type { SourceTrack } from "../sources";
import { connectMediaSession, type MediaSessionLike, type MetadataInit } from "./mediaSession";
import { connectSongNotifications } from "./notifications";
import { shortcutFor } from "./shortcuts";

const track = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: `Song ${id}`, artist: "Radiohead", album: "OK Computer", durationMs: 200_000,
  artworkUrl: `L-${id}`, thumbnailUrl: `S-${id}`, sourceUrl: null,
});

/** A player whose state the test sets directly. */
function fakePlayer() {
  let state: PlayerState = {
    track: null, status: "idle", positionSec: 0, durationSec: 0, volume: 1, muted: false, error: null,
    buffering: false, bufferedSec: 0, playId: 0,
  };
  const listeners: (() => void)[] = [];
  const calls: string[] = [];
  return {
    calls,
    getState: () => state,
    subscribe: (l: () => void) => (listeners.push(l), () => {}),
    set(patch: Partial<PlayerState>) {
      state = { ...state, ...patch };
      listeners.forEach((l) => l());
    },
    play: async () => void calls.push("play"),
    pause: async () => void calls.push("pause"),
    seek: async (p: number) => void calls.push(`seek ${p}`),
    next: () => void calls.push("next"),
    previous: () => void calls.push("previous"),
  };
}

function fakeSession() {
  const handlers = new Map<string, (d: { seekTime?: number; seekOffset?: number }) => void>();
  const session: MediaSessionLike & { positions: unknown[] } = {
    metadata: null,
    playbackState: "none",
    positions: [],
    setActionHandler(action, handler) {
      if (action === "seekbackward") throw new Error("not supported here"); // some systems lack some actions
      if (handler) handlers.set(action, handler);
    },
    setPositionState(state) {
      this.positions.push(state);
    },
  };
  return { session, handlers };
}

describe("media session", () => {
  it("describes the song with both artwork sizes and follows play state", () => {
    const player = fakePlayer();
    const { session } = fakeSession();
    const made: MetadataInit[] = [];
    connectMediaSession(session, player, (m) => (made.push(m), m));
    expect(session.playbackState).toBe("none");

    player.set({ track: track("a"), status: "loading", playId: 1, durationSec: 200 });
    expect(made).toEqual([
      {
        title: "Song a",
        artist: "Radiohead",
        album: "OK Computer",
        artwork: [
          { src: "L-a", sizes: "544x544" },
          { src: "S-a", sizes: "120x120" },
        ],
      },
    ]);
    expect(session.playbackState).toBe("paused");
    player.set({ status: "playing", positionSec: 12 });
    expect(session.playbackState).toBe("playing");
    expect(session.positions.at(-1)).toEqual({ duration: 200, position: 12, playbackRate: 1 });
    expect(made).toHaveLength(1); // metadata only rebuilt for a new song

    player.set({ track: null, status: "idle" });
    expect([session.metadata, session.playbackState]).toEqual([null, "none"]);
  });

  it("system controls drive the player; an unsupported action doesn't stop the rest", () => {
    const player = fakePlayer();
    const { session, handlers } = fakeSession();
    connectMediaSession(session, player, (m) => m);
    player.set({ track: track("a"), status: "playing", playId: 1, positionSec: 50, durationSec: 200 });
    handlers.get("pause")!({});
    handlers.get("play")!({});
    handlers.get("nexttrack")!({});
    handlers.get("previoustrack")!({});
    handlers.get("seekto")!({ seekTime: 90 });
    handlers.get("seekforward")!({});
    expect(player.calls).toEqual(["pause", "play", "next", "previous", "seek 90", "seek 60"]);
    expect(handlers.has("seekbackward")).toBe(false);
  });

  it("position is clamped into the song", () => {
    const player = fakePlayer();
    const { session } = fakeSession();
    connectMediaSession(session, player, (m) => m);
    player.set({ track: track("a"), status: "playing", playId: 1, positionSec: 250, durationSec: 200 });
    expect(session.positions.at(-1)).toEqual({ duration: 200, position: 200, playbackRate: 1 });
  });
});

describe("song notifications", () => {
  function setup(enabled = true, background = true) {
    const player = fakePlayer();
    const sent: string[] = [];
    connectSongNotifications({
      getState: player.getState,
      subscribe: player.subscribe,
      isEnabled: () => enabled,
      isInBackground: () => background,
      notify: (title, body) => sent.push(`${title} | ${body}`),
    });
    return { player, sent };
  }

  it("notifies once when a new song starts, not on pause/resume", () => {
    const { player, sent } = setup();
    player.set({ track: track("a"), status: "loading", playId: 1 });
    player.set({ status: "playing" });
    player.set({ status: "ready" });
    player.set({ status: "playing" });
    player.set({ track: track("b"), status: "playing", playId: 2 });
    expect(sent).toEqual(["Song a | Radiohead - OK Computer", "Song b | Radiohead - OK Computer"]);
  });

  it("stays quiet when the app is in front or the setting is off", () => {
    const front = setup(true, false);
    front.player.set({ track: track("a"), status: "playing", playId: 1 });
    const off = setup(false, true);
    off.player.set({ track: track("a"), status: "playing", playId: 1 });
    expect([front.sent, off.sent]).toEqual([[], []]);
  });
});

describe("keyboard shortcuts", () => {
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}, target: EventTarget | null = document.body) => ({
    key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods, target,
  });
  const el = (html: string) => {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    document.body.append(wrap);
    return wrap.querySelector("[data-t]")!;
  };

  it("maps the shortcuts", () => {
    expect(shortcutFor(key(" "))).toBe("toggle");
    expect(shortcutFor(key("ArrowRight", { ctrlKey: true }))).toBe("next");
    expect(shortcutFor(key("ArrowLeft", { ctrlKey: true }))).toBe("previous");
    expect(shortcutFor(key("ArrowUp", { ctrlKey: true }))).toBe("volumeUp");
    expect(shortcutFor(key("ArrowDown", { ctrlKey: true }))).toBe("volumeDown");
    expect(shortcutFor(key("ArrowRight"))).toBeNull();
    expect(shortcutFor(key("ArrowRight", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(shortcutFor(key("a"))).toBeNull();
  });

  it("never steals keys from typing, buttons, lists, menus or dialogs", () => {
    expect(shortcutFor(key(" ", {}, el('<input data-t>')))).toBeNull();
    expect(shortcutFor(key("ArrowRight", { ctrlKey: true }, el('<input data-t>')))).toBeNull(); // word jump
    expect(shortcutFor(key(" ", {}, el('<button data-t>x</button>')))).toBeNull();
    expect(shortcutFor(key(" ", {}, el('<div role="listbox" data-t></div>')))).toBeNull();
    expect(shortcutFor(key(" ", {}, el('<div role="dialog"><span data-t>x</span></div>')))).toBeNull();
    expect(shortcutFor(key("ArrowRight", { ctrlKey: true }, el('<div role="listbox" data-t></div>')))).toBe("next");
  });
});

describe("start times", () => {
  it("logs request-to-playing time once per song; nothing for failures or resumes", async () => {
    const { connectStartTimes } = await import("./startTimes");
    const player = fakePlayer();
    const logged: string[] = [];
    let t = 1000;
    connectStartTimes(player, (m) => logged.push(m), () => t);
    player.set({ track: track("a"), status: "loading", playId: 1 });
    t = 2850;
    player.set({ status: "playing" });
    player.set({ status: "ready" });
    player.set({ status: "playing" }); // resume after pause: not a new start
    player.set({ track: track("b"), status: "loading", playId: 2 });
    player.set({ status: "error" });
    expect(logged).toEqual(['[perf] "Song a" started 1850 ms after it was requested']);
  });
});
