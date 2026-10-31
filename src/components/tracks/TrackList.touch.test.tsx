// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../../sources";
import { NavigationContext } from "../../navigation";
import { TrackList } from "./TrackList";

// A phone: tap to play, ⋯ opens a bottom sheet.
vi.mock("../../platform", () => ({
  platform: { isTouch: true, isAndroid: true, hasOfflineDownloads: true, osName: "Android", deviceName: "device" },
  isAndroid: true,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const song = (id: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist: "Portishead", album: "Dummy", durationMs: 262_000, artworkUrl: null, sourceUrl: null,
});
const SONGS = [song("a", "Roads"), song("b", "Glory Box")];

function setup() {
  const log: string[] = [];
  render(
    <NavigationContext.Provider value={() => {}}>
      <input aria-label="Search" />
      <TrackList
        label="Songs"
        tracks={SONGS}
        selectedId={null}
        onSelect={(k) => log.push(`select ${k}`)}
        onActivate={(t) => log.push(`play ${t.sourceId}`)}
        currentId={null}
        playing={false}
        onTogglePlay={() => {}}
        stale={false}
        menuActions={(t) => [{ label: "Add to queue", onSelect: () => log.push(`queue ${t.sourceId}`) }]}
      />
    </NavigationContext.Provider>,
  );
  return log;
}

describe("song list on a phone", () => {
  it("a tap plays; the list never takes focus or keeps a selection", () => {
    const log = setup();
    fireEvent.click(screen.getByText("Roads"));
    expect(log).toEqual(["play a"]);
    expect(screen.getByRole("listbox").hasAttribute("tabindex")).toBe(false);
  });

  it("⋯ opens a sheet about the song, even with the keyboard up, and the keyboard closing doesn't close it", () => {
    const log = setup();
    const search = screen.getByLabelText("Search");
    search.focus();
    fireEvent.click(screen.getByRole("button", { name: "More options for Glory Box" }));
    expect(log).toEqual([]); // neither played nor selected
    expect(document.activeElement).not.toBe(search); // the keyboard goes away
    const sheet = screen.getByRole("menu", { name: "Options for Glory Box" });
    expect(within(sheet).getByText("Portishead")).toBeTruthy();
    fireEvent(window, new Event("resize")); // the page grows back as the keyboard closes
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Add to queue" }));
    expect(log).toEqual(["queue b"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a long press opens the sheet; the tap that opened it doesn't close it, a later tap outside does", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    setup();
    fireEvent.contextMenu(screen.getByText("Roads"));
    const backdrop = screen.getByRole("menu").parentElement!;
    fireEvent.click(backdrop); // the long press lifting
    expect(screen.queryByRole("menu")).not.toBeNull();
    now += 1000;
    fireEvent.click(backdrop);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
