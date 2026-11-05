import { describe, expect, it } from "vitest";
import type { LibraryTrack } from "../library/types";
import type { SourceTrack } from "../sources";
import { SourceError } from "../sources/types";
import type { ImportApi, ImportRequest, PreviousImport } from "./importApi";
import { createImportSession, summarize } from "./importSession";

const yt = (id: string, title: string, artist: string, durationMs = 263_000): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist, album: null, durationMs, artworkUrl: null, sourceUrl: null,
});

// A 4-song export: one clear match, one only as a live version, one not on YouTube, one ambiguous length.
const CSV =
  "Track URI,Track Name,Artist Name(s),Album Name,Duration (ms)\n" +
  "spotify:track:aaaaaaaaaaaaaaaaaaaaaa,Karma Police,Radiohead,OK Computer,263000\n" +
  "spotify:track:bbbbbbbbbbbbbbbbbbbbbb,Creep,Radiohead,Pablo Honey,238000\n" +
  "spotify:track:cccccccccccccccccccccc,Unreleased Demo,Nobody Knows,,180000\n" +
  "spotify:track:dddddddddddddddddddddd,Paranoid Android,Radiohead,OK Computer,387000\n";

const RESULTS: Record<string, SourceTrack[]> = {
  "karma police radiohead": [yt("kp", "Karma Police", "Radiohead", 262_000), yt("ns", "No Surprises", "Radiohead")],
  "creep radiohead": [yt("creep-live", "Creep (Live)", "Radiohead", 250_000), yt("creep-tlc", "Creep", "TLC", 269_000)],
  "unreleased demo nobody knows": [],
  "paranoid android radiohead": [yt("pa-edit", "Paranoid Android", "Radiohead", 200_000)],
  "creep studio": [yt("creep", "Creep", "Radiohead", 238_000)],
};

function fakeApi(options: { previous?: PreviousImport | null; failFirst?: string[]; failAlways?: string[] } = {}) {
  const searched: string[] = [];
  const imported: ImportRequest[] = [];
  const failures = new Set(options.failFirst ?? []);
  const api: ImportApi = {
    async search(q) {
      searched.push(q);
      if (options.failAlways?.includes(q)) throw new SourceError("network", "offline");
      if (failures.delete(q)) throw new SourceError("network", "Read timed out");
      return RESULTS[q] ?? [];
    },
    previousImport: async () => options.previous ?? null,
    async importPlaylist(req) {
      imported.push(req);
      return { id: 42, name: req.name } as never;
    },
  };
  return { api, searched, imported };
}

describe("import session", () => {
  it("reads the file, matches each song, and sorts them into matched / uncertain / not found", async () => {
    const { api, searched } = fakeApi();
    const s = createImportSession(api, 0);
    await s.start(CSV, "Road_trip.csv");
    const st = s.getState();
    expect(st.phase).toBe("review");
    expect(st.name).toBe("Road trip");
    expect(searched).toEqual(["karma police radiohead", "creep radiohead", "unreleased demo nobody knows", "paranoid android radiohead"]);
    expect(st.rows.map((r) => r.status)).toEqual(["matched", "uncertain", "notFound", "uncertain"]);
    expect(summarize(st.rows)).toEqual({ matched: 1, uncertain: 2, notFound: 1, importing: 3 });
    expect(st.rows[1].chosen?.sourceId).toBe("creep-live"); // best guess picked, to review
  });

  it("the user can pick another candidate, search again, or skip; counts follow", async () => {
    const { api, imported } = fakeApi();
    const s = createImportSession(api, 0);
    await s.start(CSV, "Road_trip.csv");
    await s.searchAgain(1, "creep studio");
    const studio = s.getState().rows[1].candidates[0].track;
    expect(studio.sourceId).toBe("creep");
    s.choose(1, studio);
    s.choose(3, null); // skip the short edit
    expect(summarize(s.getState().rows)).toEqual({ matched: 2, uncertain: 0, notFound: 2, importing: 2 });

    await s.confirm();
    expect(s.getState().phase).toBe("done");
    expect(imported[0]).toEqual({
      name: "Road trip",
      originSource: "spotify",
      originId: "road trip",
      entries: [
        { track: expect.objectContaining({ sourceId: "kp" }), originId: "aaaaaaaaaaaaaaaaaaaaaa" },
        { track: expect.objectContaining({ sourceId: "creep" }), originId: "bbbbbbbbbbbbbbbbbbbbbb" },
      ],
      replacePlaylistId: null,
    });
  });

  it("importing the same playlist again offers to update it and reuses earlier matches without searching", async () => {
    const earlierCreep = { source: "youtube", sourceId: "creep", title: "Creep", artistName: "Radiohead", durationMs: 238_000 } as LibraryTrack;
    const previous = { id: 7, name: "My road trip", matches: [{ originId: "bbbbbbbbbbbbbbbbbbbbbb", track: earlierCreep }] } as PreviousImport;
    const { api, searched, imported } = fakeApi({ previous });
    const s = createImportSession(api, 0);
    await s.start(CSV, "Road_trip.csv");
    expect(s.getState()).toMatchObject({ mode: "update", name: "My road trip" }); // keeps the name given here
    expect(searched).not.toContain("creep radiohead"); // the hand-picked match from last time is kept
    expect(s.getState().rows[1]).toMatchObject({ status: "matched", reused: true, chosen: expect.objectContaining({ sourceId: "creep" }) });
    await s.confirm();
    expect(imported[0].replacePlaylistId).toBe(7);

    const again = createImportSession(fakeApi({ previous }).api, 0);
    await again.start(CSV, "Road_trip.csv");
    again.setMode("new");
    expect(again.getState().name).toBe("Road trip");
  });

  it("a brief network problem is retried once; a lasting one marks just that song", async () => {
    const { api, searched } = fakeApi({ failFirst: ["karma police radiohead"], failAlways: ["creep radiohead"] });
    const s = createImportSession(api, 0);
    await s.start(CSV, "x.csv");
    const rows = s.getState().rows;
    expect(rows[0].status).toBe("matched"); // worked on the retry
    expect(rows[1]).toMatchObject({ status: "failed", error: "offline" });
    expect(searched.filter((q) => q === "karma police radiohead")).toHaveLength(2);
    expect(summarize(rows).notFound).toBe(2);
  });

  it("cancel stops the searches and saves nothing", async () => {
    const { api, searched, imported } = fakeApi();
    let release: () => void = () => {};
    const slow: ImportApi = { ...api, search: async (q) => (searched.length === 0 && (await new Promise<void>((r) => (release = r))), api.search(q)) };
    const s = createImportSession(slow, 0);
    const running = s.start(CSV, "x.csv");
    await new Promise((r) => setTimeout(r, 0));
    s.cancel();
    release();
    await running;
    expect(searched.length).toBeLessThanOrEqual(1);
    expect(s.getState().phase).toBe("idle");
    expect(imported).toEqual([]);
  });

  it("a file that isn't an export is explained, nothing searched", async () => {
    const { api, searched } = fakeApi();
    const s = createImportSession(api, 0);
    await s.start("Name,Price\nBread,2\n", "groceries.csv");
    expect(s.getState()).toMatchObject({ phase: "idle", error: expect.stringContaining("Track Name") });
    expect(searched).toEqual([]);
  });

  it("if saving fails, the review stays as it was with the reason", async () => {
    const { api } = fakeApi();
    const s = createImportSession({ ...api, importPlaylist: async () => Promise.reject(new Error("database is locked")) }, 0);
    await s.start(CSV, "x.csv");
    await s.confirm();
    expect(s.getState()).toMatchObject({ phase: "review", error: "database is locked" });
  });
});

describe("importing by link (Android: a Spotify link)", () => {
  const read = {
    source: "spotify", originId: "4rnleEAOdmFAbRcNCgZMpY", name: "Road trip", skipped: [], truncated: true,
    tracks: [{ originId: "aaaaaaaaaaaaaaaaaaaaaa", title: "Karma Police", artists: ["Radiohead"], album: null, durationMs: 263000 }],
  };

  it("reads the playlist, then matches its songs as a file's are", async () => {
    const { api, searched } = fakeApi();
    const links: string[] = [];
    const session = createImportSession({ ...api, readLink: async (link) => (links.push(link), read) }, 0);
    await session.startFromLink("https://open.spotify.com/playlist/4rnleEAOdmFAbRcNCgZMpY");
    expect(links).toEqual(["https://open.spotify.com/playlist/4rnleEAOdmFAbRcNCgZMpY"]);
    expect(searched).toEqual(["karma police radiohead"]);
    const s = session.getState();
    expect(s.phase).toBe("review");
    expect(s.name).toBe("Road trip");
    expect(s.playlist!.truncated).toBe(true);
  });

  it("a link that can't be read says why, with the link (not the file)", async () => {
    const { api } = fakeApi();
    const session = createImportSession({ ...api, readLink: async () => { throw new Error("Spotify didn't find that playlist (is it public?)"); } }, 0);
    await session.startFromLink("https://open.spotify.com/playlist/nope");
    expect(session.getState()).toMatchObject({
      phase: "idle", error: "Spotify didn't find that playlist (is it public?)", linkFailed: true, link: "https://open.spotify.com/playlist/nope",
    });
  });
});
