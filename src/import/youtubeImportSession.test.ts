import { describe, expect, it } from "vitest";
import contract from "../../contracts/youtube_playlist.json";
import type { SourceTrack } from "../sources/types";
import type { ImportRequest, PreviousImport } from "./importApi";
import { createYouTubeImportSession, repeatCount, songsToImport, type PlaylistRead, type YouTubeImportApi } from "./youtubeImportSession";

// The type checker refuses to build if the playlist status shape drifts from what Python sends
// (every field is checked; only "state" is widened, since JSON gives it as plain text).
const checked: Omit<PlaylistRead, "state"> & { state: string } = contract;
const done = checked as PlaylistRead;
const t = (id: string) => ({ source: "youtube", sourceId: id, title: id }) as SourceTrack;

function fakeApi(statuses: PlaylistRead[], options: { previous?: PreviousImport | null; startError?: unknown } = {}) {
  const calls: string[] = [];
  const imported: ImportRequest[] = [];
  let i = 0;
  const api: YouTubeImportApi = {
    async start(link) {
      calls.push(`start ${link}`);
      if (options.startError) throw options.startError;
      return { jobId: "job1", playlistId: "PL1" };
    },
    async status() {
      calls.push("status");
      return statuses[Math.min(i++, statuses.length - 1)];
    },
    async cancel() {
      calls.push("cancel");
    },
    previousImport: async () => options.previous ?? null,
    async importPlaylist(req) {
      imported.push(req);
      return { id: 3, name: req.name } as never;
    },
  };
  return { api, calls, imported };
}
const running = (fetched: number, total: number | null = 3): PlaylistRead => ({ ...done, state: "running", fetched, total, tracks: [], skipped: [] });
const noWait = async () => {};

describe("YouTube playlist import", () => {
  it("polls while reading (progress visible), then reviews the songs", async () => {
    const { api, calls } = fakeApi([running(0), running(2), done]);
    const s = createYouTubeImportSession(api, noWait);
    const seen: number[] = [];
    s.subscribe(() => seen.push(s.getState().read?.fetched ?? -1));
    await s.start("https://www.youtube.com/playlist?list=PL1");
    expect(calls).toEqual(["start https://www.youtube.com/playlist?list=PL1", "status", "status", "status"]);
    expect(seen).toContain(2);
    expect(s.getState()).toMatchObject({ phase: "review", name: "Road trip", mode: "new" });
  });

  it("imports a normal playlist with its cover, description and each video's id", async () => {
    const { api, imported } = fakeApi([done]);
    const s = createYouTubeImportSession(api, noWait);
    await s.start("link");
    await s.confirm();
    expect(s.getState().phase).toBe("done");
    expect(imported[0]).toMatchObject({
      name: "Road trip",
      originSource: "youtube",
      originId: done.playlistId,
      replacePlaylistId: null,
      coverUrl: done.artworkUrl,
      description: "Songs for the car",
    });
    expect(imported[0].entries.map((e) => [e.track.sourceId, e.originId])).toEqual(done.tracks.map((t) => [t.sourceId, t.sourceId]));
  });

  it("repeated videos are left out unless kept", () => {
    const read = { ...done, tracks: [t("a"), t("b"), t("a"), t("a")] };
    expect(repeatCount(read)).toBe(2);
    expect(songsToImport({ read, keepRepeats: false }).map((x) => x.sourceId)).toEqual(["a", "b"]);
    expect(songsToImport({ read, keepRepeats: true })).toHaveLength(4);
  });

  it("importing the same playlist again offers to update it", async () => {
    const previous = { id: 7, name: "My road trip", importedAt: 1, matches: [] } as unknown as PreviousImport;
    const { api, imported } = fakeApi([done], { previous });
    const s = createYouTubeImportSession(api, noWait);
    await s.start("link");
    expect(s.getState()).toMatchObject({ mode: "update", name: "My road trip" });
    await s.confirm();
    expect(imported[0].replacePlaylistId).toBe(7);
  });

  it("a link that isn't a playlist, or a playlist that fails, is explained", async () => {
    const bad = createYouTubeImportSession(fakeApi([], { startError: { code: "invalid_request", message: "That link is to a single video, not a playlist." } }).api, noWait);
    await bad.start("https://youtu.be/x");
    expect(bad.getState()).toMatchObject({ phase: "idle", error: "That link is to a single video, not a playlist." });
    const failed = createYouTubeImportSession(fakeApi([running(1), { ...done, state: "failed", error: { code: "not_found", message: "This playlist is private." } }]).api, noWait);
    await failed.start("link");
    expect(failed.getState()).toMatchObject({ phase: "idle", error: "This playlist is private." });
  });

  it("cancel stops polling and tells the service to stop reading", async () => {
    const { api, calls } = fakeApi([running(1, 1000)]);
    let release: () => void = () => {};
    const s = createYouTubeImportSession(api, () => new Promise<void>((r) => (release = r)));
    const reading = s.start("link");
    await new Promise((r) => setTimeout(r, 0));
    expect(s.getState().phase).toBe("reading");
    s.cancel();
    release();
    await reading;
    expect(calls.filter((c) => c === "status")).toHaveLength(1);
    expect(calls).toContain("cancel");
    expect(s.getState().phase).toBe("idle");
  });
});
