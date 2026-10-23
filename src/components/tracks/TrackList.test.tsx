// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceTrack } from "../../sources";
import { NavigationContext } from "../../navigation";
import { TrackList } from "./TrackList";

// Rust is faked: "cached" lists the songs in the cache; removing one is recorded.
let cached: string[] = [];
const removed: unknown[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { songs?: unknown }) => {
    if (command === "cache_downloaded") return cached;
    if (command === "cache_remove_tracks") {
      removed.push(args.songs);
      cached = [];
      return { removed: 1, freedBytes: 3 * 1024 ** 2, kept: [] };
    }
    return [];
  }),
}));
afterEach(cleanup);

/** Tab into the list (the keyboard, not a tap). */
const tabInto = (el: HTMLElement) => {
  fireEvent.keyDown(document, { key: "Tab" });
  fireEvent.focus(el);
};

const song = (id: string, title: string): SourceTrack => ({
  source: "youtube", sourceId: id, title, artist: "Radiohead", album: "OK Computer", durationMs: 262_000,
  artworkUrl: null, sourceUrl: null,
});
const SONGS = [song("a", "Karma Police"), song("b", "No Surprises"), song("c", "Lucky")];

/** TrackList with its selection held in state, as the views do. */
function Harness(props: Partial<React.ComponentProps<typeof TrackList>> & { log: string[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const { log, ...rest } = props;
  return (
    <TrackList
      label="Songs"
      tracks={SONGS}
      selectedId={selected}
      onSelect={(k) => {
        log.push(`select ${k}`);
        setSelected(k);
      }}
      onActivate={(t, i) => log.push(`play ${t.sourceId}@${i}`)}
      currentId={null}
      playing={false}
      onTogglePlay={() => log.push("toggle")}
      stale={false}
      menuActions={(t, i) => [{ label: "Play next", onSelect: () => log.push(`next ${t.sourceId}@${i}`) }]}
      {...rest}
    />
  );
}

describe("TrackList", () => {
  it("shows one option per song, with title, artist, album, length and extra columns", () => {
    render(<Harness log={[]} extras={[{ header: "Plays", render: (_, i) => `${i + 1} plays` }]} />);
    const list = screen.getByRole("listbox", { name: "Songs" });
    const rows = within(list).getAllByRole("option");
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("Karma Police");
    expect(rows[0].textContent).toContain("Radiohead");
    expect(rows[0].textContent).toContain("OK Computer");
    expect(rows[0].textContent).toContain("4:22");
    expect(screen.getByText("Plays")).toBeTruthy();
    expect(rows[2].textContent).toContain("3 plays");
  });

  it("click selects; double-click plays that row", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const rows = screen.getAllByRole("option");
    fireEvent.click(rows[1]);
    expect(rows[1].getAttribute("aria-selected")).toBe("true");
    fireEvent.doubleClick(rows[2]);
    expect(log).toEqual(["select b", "play c@2"]);
  });

  it("keyboard: arrows, Home/End move the selection; Enter plays it", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const list = screen.getByRole("listbox");
    tabInto(list); // selects the first row
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "End" });
    fireEvent.keyDown(list, { key: "Home" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(log).toEqual(["select a", "select b", "select c", "select a", "play a@0"]);
    expect(list.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0].id);
  });

  it("a tap or click doesn't jump to the first row (the page would scroll back to the top)", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const list = screen.getByRole("listbox");
    const third = screen.getAllByRole("option")[2];
    fireEvent.pointerDown(third);
    fireEvent.focus(list); // focus follows the press
    fireEvent.click(third);
    expect(log).toEqual(["select c"]);
  });

  it("focus coming back to the list (a dialog closing, the app resuming) doesn't jump to the first row", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.focus(screen.getByRole("listbox"));
    expect(log).toEqual([]);
  });

  it("the menu has the view's actions plus playlist, info and favorites, for the right row", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    fireEvent.click(screen.getByRole("button", { name: "More options for No Surprises" }));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).toEqual(["Play next", "Add to playlist…", "Go to Radiohead", "Song info", "Add to favorites", "Exclude from taste profile"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Play next" }));
    expect(log).toContain("next b@1");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a cached song's menu can remove it from the cache", async () => {
    const { offline } = await import("../../cache/offline");
    cached = ["youtube-b"];
    await offline.refresh();
    render(<Harness log={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "More options for Karma Police" }));
    expect(screen.queryByRole("menuitem", { name: "Remove from cache" }), "not cached: not offered").toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "More options for No Surprises" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Remove from cache" })));
    await waitFor(() => expect(removed).toEqual([[{ source: "youtube", sourceId: "b" }]]));
  });

  it("the same song twice: rows are told apart by their keys", () => {
    const log: string[] = [];
    const twice = [SONGS[0], SONGS[1], SONGS[0]];
    render(<Harness log={log} tracks={twice} keys={["e1", "e2", "e3"]} />);
    const rows = screen.getAllByRole("option");
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    fireEvent.contextMenu(rows[2]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Play next" }));
    expect(log).toEqual(["select e3", "next a@2"]);
  });

  it("Alt+Down moves the selected row when reordering is allowed, and does nothing otherwise", () => {
    const moved: string[] = [];
    const { unmount } = render(<Harness log={[]} onMove={(k, to) => moved.push(`${k}->${to}`)} />);
    const list = screen.getByRole("listbox");
    tabInto(list);
    fireEvent.keyDown(list, { key: "ArrowDown", altKey: true });
    expect(moved).toEqual(["a->1"]);
    unmount();
    const log: string[] = [];
    render(<Harness log={log} />);
    const plain = screen.getByRole("listbox");
    tabInto(plain);
    fireEvent.keyDown(plain, { key: "ArrowDown", altKey: true });
    expect(log).toEqual(["select a"]); // no move, no selection change
  });

  it("Ctrl+arrows are left to the app shortcuts (volume, next/previous), not used to move the selection", () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const list = screen.getByRole("listbox");
    tabInto(list);
    for (const key of ["ArrowDown", "ArrowUp", "End", "Home"]) fireEvent.keyDown(list, { key, ctrlKey: true });
    expect(log).toEqual(["select a"]);
  });

  it("the playing row shows Pause, and its button toggles playback", () => {
    const log: string[] = [];
    render(<Harness log={log} currentId="b" playing />);
    fireEvent.click(screen.getByRole("button", { name: "Pause No Surprises" }));
    expect(log).toEqual(["toggle"]);
    expect(screen.getByLabelText("Now playing")).toBeTruthy();
  });

  it("artist names open the artist's page, without selecting or playing the row", () => {
    const log: string[] = [];
    const navigated: unknown[] = [];
    const collab = { ...SONGS[0], artist: "Daft Punk, Pharrell Williams", artistRefs: [{ name: "Daft Punk", id: "UC1" }, { name: "Pharrell Williams", id: "UC2" }] };
    render(
      <NavigationContext.Provider value={(...a) => navigated.push(a)}>
        <Harness log={log} tracks={[collab, SONGS[1]]} />
      </NavigationContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pharrell Williams" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Daft Punk" }));
    expect(navigated).toEqual([["artist", { name: "Pharrell Williams", id: "UC2" }]]);
    expect(log).toEqual([]); // the row wasn't selected or played
    // Songs saved without artist ids: the names still link (found by name on the page).
    fireEvent.click(screen.getByRole("button", { name: "Radiohead" }));
    expect(navigated.at(-1)).toEqual(["artist", { name: "Radiohead", id: null }]);
  });
});
