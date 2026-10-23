// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import album from "../../contracts/album.json";
import artistPage from "../../contracts/artist_page.json";
import channelPage from "../../contracts/channel_page.json";

// Only Rust is faked; YouTube's answers are the shared contract samples.
const calls: { command: string; args: Record<string, unknown> }[] = [];
let failArtist = false;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "source_find_artist") return { id: artistPage.id, name: "Radiohead", artworkUrl: null };
    if (command === "source_get_artist") {
      if (args.artistId === "UCsXVk37bltHxD1rDPwtNM8Q") throw { code: "not_found", message: "this channel isn't a music artist" };
      if (args.artistId === "UCmassiveAttackMassive01") throw { code: "source", message: "unexpected response from YouTube Music" };
      if (failArtist) throw { code: "network", message: "could not reach YouTube Music" };
      return artistPage;
    }
    if (command === "source_get_album") return album;
    if (command === "source_get_channel") return channelPage;
    if (command === "player_prepare") return new Promise(() => {});
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));
// The phone layout can be switched on per test.
const touch = { on: false };
vi.mock("../platform", async (original) => {
  const real = await original<typeof import("../platform")>();
  return { ...real, platform: new Proxy(real.platform, { get: (p, key) => (key === "isTouch" ? touch.on : p[key as keyof typeof p]) }) };
});
afterEach(() => {
  cleanup();
  touch.on = false;
  calls.length = 0;
});

const prepared = () => calls.filter((c) => c.command === "player_prepare").map((c) => (c.args.track as { title: string }).title);

describe("artist page", () => {
  it("found by name; shows every section; albums open in place and play; similar artists link on", async () => {
    const { ArtistView } = await import("./ArtistView");
    const navigated: unknown[] = [];
    render(<ArtistView onNavigate={(...a) => navigated.push(a)} artist={{ name: "Radiohead", id: null }} />);

    expect(await screen.findByRole("heading", { name: "Radiohead", level: 1 })).toBeTruthy();
    expect(calls.map((c) => c.command).slice(0, 2)).toEqual(["source_find_artist", "source_get_artist"]);
    for (const section of ["Popular", "Albums", "Singles & EPs", "Appears on", "Similar artists"]) {
      expect(screen.getByRole("region", { name: section })).toBeTruthy();
    }
    expect(within(screen.getByRole("region", { name: "Appears on" })).getByText("Daydreaming Remix")).toBeTruthy();

    // Open "OK Computer": its tracks load underneath, and Play starts them.
    fireEvent.click(screen.getByRole("button", { name: /OK Computer/ }));
    const panel = await screen.findByLabelText("OK Computer", { selector: "div" });
    expect(await within(panel).findByText("Airbag")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Play" }));
    await waitFor(() => expect(prepared()).toEqual(["Airbag"]));

    fireEvent.click(screen.getByRole("button", { name: "Thom Yorke" }));
    expect(navigated).toEqual([["artist", { name: "Thom Yorke", id: "UCtHomYorkeThomYorke0001" }]]);
  });

  it("on a phone an album opens as its own page (in place it would be below every cover)", async () => {
    touch.on = true;
    const { ArtistView } = await import("./ArtistView");
    const navigated: unknown[] = [];
    render(<ArtistView onNavigate={(...a) => navigated.push(a)} artist={{ name: "Radiohead", id: null }} />);
    fireEvent.click(await screen.findByRole("button", { name: /OK Computer/ }));
    expect(navigated).toEqual([["collection", { kind: "album", id: expect.any(String), title: "OK Computer" }]]);
    expect(screen.queryByLabelText("OK Computer", { selector: "div" })).toBeNull();
  });

  it("a channel that isn't a music artist (a video's uploader) opens as a channel page", async () => {
    const { ArtistView } = await import("./ArtistView");
    render(<ArtistView onNavigate={() => {}} artist={{ name: "Kurzgesagt", id: "UCsXVk37bltHxD1rDPwtNM8Q" }} />);
    expect(await screen.findByRole("region", { name: "Latest uploads" })).toBeTruthy();
    expect(screen.getByText("Channel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
  });

  it("an artist whose page fails for another reason is never shown as a bare channel", async () => {
    const { ArtistView } = await import("./ArtistView");
    render(<ArtistView onNavigate={() => {}} artist={{ name: "Massive Attack", id: "UCmassiveAttackMassive01" }} />);
    expect(await screen.findByText("unexpected response from YouTube Music")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("Channel")).toBeNull();
    expect(calls.some((c) => c.command === "source_get_channel" && c.args.channelId === "UCmassiveAttackMassive01")).toBe(false);
  });

  it("a failure says why, and Try again recovers", async () => {
    failArtist = true;
    const { ArtistView } = await import("./ArtistView");
    // An artist not opened before (pages are remembered for a while, across tests too).
    render(<ArtistView onNavigate={() => {}} artist={{ name: "Portishead", id: "UCportisheadPortishead01" }} />);
    expect(await screen.findByText("could not reach YouTube Music")).toBeTruthy();
    failArtist = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Popular" })).toBeTruthy();
  });
});
