import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
const { createFollowStore, listReleases, CHECK_EVERY_MS } = await import("./followStore");
import type { ArtistPage, ChannelPage, ChannelUpload, Release } from "../sources/types";

const NOW = new Date("2026-10-16T12:00:00Z").getTime();
const release = (id: string, year: string, kind = "Single"): Release => ({ id, title: id, kind, year, artworkUrl: null });
const page = (id: string, name: string, releases: Release[]): ArtistPage => ({
  id, name, description: null, artworkUrl: null, popular: [], albums: releases.filter((r) => r.kind === "Album"),
  singles: releases.filter((r) => r.kind !== "Album"), appearsOn: [], related: [],
});

function setup(saved: unknown = null) {
  let now = NOW;
  const pages = new Map<string, ArtistPage>();
  const channels = new Map<string, ChannelPage>();
  const save = vi.fn(async () => {});
  const store = createFollowStore({
    loadSaved: async () => saved,
    save,
    page: async (id) => {
      const p = pages.get(id);
      if (!p) throw new Error("offline");
      return p;
    },
    channel: async (id) => {
      const c = channels.get(id);
      if (!c) throw new Error("offline");
      return c;
    },
    now: () => now,
  });
  return { store, pages, channels, save, later: (ms: number) => (now += ms) };
}

describe("following artists", () => {
  it("what's out when you follow isn't new; recent releases are still listed", async () => {
    const { store, save } = setup();
    await store.follow(page("UC1", "Portishead", [release("old", "2008", "Album"), release("recent", "2026")]));
    const s = store.getState();
    expect(s.artists.map((a) => a.name)).toEqual(["Portishead"]);
    expect(s.releases.map((r) => [r.id, r.foundAt])).toEqual([["recent", 0]]);
    expect(s.releases[0].artistRefs).toEqual([{ name: "Portishead", id: "UC1" }]);
    expect(store.newCount()).toBe(0);
    expect(save).toHaveBeenCalled();
  });

  it("a check finds releases that weren't on the page before, newest first, until seen", async () => {
    const { store, pages, later } = setup();
    await store.follow(page("UC1", "Portishead", [release("recent", "2026")]));
    await store.follow(page("UC2", "Massive Attack", [release("mezzanine", "1998", "Album")]));
    later(1000);
    pages.set("UC1", page("UC1", "Portishead", [release("brand-new", "2026", "Album"), release("recent", "2026")]));
    pages.set("UC2", page("UC2", "Massive Attack", [release("ma-single", "2026"), release("mezzanine", "1998", "Album")]));
    expect(await store.check()).toBe(2);
    expect(store.newCount()).toBe(2);
    expect(store.getState().releases.map((r) => r.id).sort()).toEqual(["brand-new", "ma-single", "recent"]);
    expect(store.getState().releases.at(-1)!.id).toBe("recent"); // already out: after the found ones
    expect(await store.check()).toBe(0); // nothing new the second time
    later(1000);
    store.markSeen();
    expect(store.newCount()).toBe(0);
  });

  it("checks only when due, and a failed check isn't counted as checked", async () => {
    const { store, pages, later } = setup();
    await store.follow(page("UC1", "Portishead", [release("dummy", "1994", "Album")]));
    expect(await store.checkIfDue()).toBe(0); // offline: the page fails
    expect(store.getState().error).toBe("offline");
    expect(store.getState().checkedAt).toBe(0);
    pages.set("UC1", page("UC1", "Portishead", [release("x", "2026")]));
    expect(await store.checkIfDue()).toBe(1);
    later(CHECK_EVERY_MS / 2);
    pages.set("UC1", page("UC1", "Portishead", [release("x", "2026"), release("y", "2026")]));
    expect(await store.checkIfDue()).toBe(0); // checked recently
    later(CHECK_EVERY_MS);
    expect(await store.checkIfDue()).toBe(1);
  });

  it("unfollowing removes the artist and their releases", async () => {
    const { store } = setup();
    await store.follow(page("UC1", "Portishead", [release("a", "2026")]));
    await store.unfollow("UC1");
    expect(store.getState().artists).toEqual([]);
    expect(store.getState().releases).toEqual([]);
    expect(store.getState().known).toEqual({});
  });

  it("loads what was saved, ignoring anything malformed", async () => {
    const saved = { artists: [{ id: "UC1", name: "P", artworkUrl: null, followedAt: 1 }], known: { UC1: ["a"] }, releases: [], checkedAt: 5, seenAt: 3 };
    const ok = setup(saved);
    await ok.store.load();
    expect(ok.store.isFollowing("UC1")).toBe(true);
    const bad = setup({ artists: "nope" });
    await bad.store.load();
    expect(bad.store.getState().artists).toEqual([]);
  });

  it("lists recent years and anything found in the last three months", () => {
    const r = (id: string, year: string, foundAt: number) => ({ ...release(id, year), artistId: "UC1", artist: "P", foundAt });
    const listed = listReleases([r("2019", "2019", 0), r("2025", "2025", 0), r("found-2019", "2019", NOW - 1000), r("long-ago", "2019", NOW - 200 * 86_400_000)], NOW);
    expect(listed.map((x) => x.id)).toEqual(["found-2019", "2025"]);
  });
});

const DAY = 86_400_000;
const upload = (id: string, publishedAt: number | null): ChannelUpload => ({
  source: "youtube", sourceId: id, title: id, artist: "Lex Fridman", album: null, durationMs: 3_600_000, artworkUrl: null, sourceUrl: null,
  publishedAt,
});
const channel = (id: string, name: string, uploads: ChannelUpload[]): ChannelPage => ({
  id, name, artworkUrl: null, subscribers: 5_000_000, description: null, uploads,
});

describe("a page that was empty when followed", () => {
  it("its first real answer is what's already out, not a pile of new releases", async () => {
    const { store, pages, later } = setup();
    await store.follow(page("UC1", "Portishead", [])); // e.g. not reachable from that network
    later(1000);
    pages.set("UC1", page("UC1", "Portishead", [release("dummy", "1994", "Album"), release("recent", "2026")]));
    expect(await store.check()).toBe(0);
    expect(store.getState().releases.map((r) => [r.id, r.foundAt])).toEqual([["recent", 0]]);
    later(1000);
    pages.set("UC1", page("UC1", "Portishead", [release("brand-new", "2026"), release("dummy", "1994", "Album"), release("recent", "2026")]));
    expect(await store.check()).toBe(1); // from then on, new is new
  });
});

describe("following channels", () => {
  it("lists last month's uploads when you follow, none of them new", async () => {
    const { store } = setup();
    await store.followChannel(channel("UCLEX", "Lex Fridman", [upload("recent", NOW - 3 * DAY), upload("old", NOW - 90 * DAY), upload("undated", null)]));
    const s = store.getState();
    expect(s.channels.map((c) => c.name)).toEqual(["Lex Fridman"]);
    expect(s.uploads.map((u) => [u.sourceId, u.foundAt, u.channelId])).toEqual([["recent", 0, "UCLEX"]]);
    expect(store.isFollowingChannel("UCLEX")).toBe(true);
    expect(store.isFollowing("UCLEX")).toBe(false); // channels and artists are kept apart
    expect(store.newCount()).toBe(0);
  });

  it("a check finds new uploads alongside new releases, and they count until seen", async () => {
    const { store, pages, channels, later } = setup();
    await store.follow(page("UC1", "Portishead", [release("dummy", "1994", "Album")]));
    await store.followChannel(channel("UCLEX", "Lex Fridman", [upload("ep1", NOW - DAY)]));
    later(1000);
    pages.set("UC1", page("UC1", "Portishead", [release("single", "2026")]));
    channels.set("UCLEX", channel("UCLEX", "Lex Fridman", [upload("ep2", NOW), upload("ep1", NOW - DAY)]));
    expect(await store.check()).toBe(2);
    expect(store.getState().uploads.map((u) => u.sourceId)).toEqual(["ep2", "ep1"]); // found first
    expect(store.newCount()).toBe(2);
    later(1000);
    store.markSeen();
    expect(store.newCount()).toBe(0);
    expect(await store.check()).toBe(0);
  });

  it("unfollowing a channel removes it and its uploads, not the artists", async () => {
    const { store } = setup();
    await store.follow(page("UC1", "Portishead", [release("a", "2026")]));
    await store.followChannel(channel("UCLEX", "Lex Fridman", [upload("ep1", NOW)]));
    await store.unfollowChannel("UCLEX");
    const s = store.getState();
    expect([s.channels, s.uploads, s.knownUploads]).toEqual([[], [], {}]);
    expect(s.artists.map((a) => a.name)).toEqual(["Portishead"]);
  });

  it("follows saved before channels existed still load", async () => {
    const { store } = setup({ artists: [{ id: "UC1", name: "P", artworkUrl: null, followedAt: 1 }], known: {}, releases: [], checkedAt: 0, seenAt: 0 });
    await store.load();
    expect(store.isFollowing("UC1")).toBe(true);
    expect(store.getState().channels).toEqual([]);
  });
});
