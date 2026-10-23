// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: { command: string; args: Record<string, unknown> }[] = [];
const yt = (id: string, title: string, artist: string, durationMs: number) => ({
  source: "youtube", sourceId: id, title, artist, album: null, durationMs, artworkUrl: null, sourceUrl: null,
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "import_search") {
      const q = args.query as string;
      if (q.startsWith("karma police")) return [yt("kp", "Karma Police", "Radiohead", 263_000)];
      if (q === "creep studio") return [yt("creep", "Creep", "Radiohead", 238_000)];
      if (q.startsWith("creep")) return [yt("creep-live", "Creep (Live)", "Radiohead", 250_000), yt("creep-tlc", "Creep", "TLC", 269_000)];
      return [];
    }
    if (command === "playlists_previous_import") return null;
    if (command === "player_prepare") return new Promise(() => {}); // the player starts loading it
    if (command === "playlists_import") return { id: 9, name: (args.import as { name: string }).name, trackCount: 2 };
    return [];
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));
afterEach(cleanup);

const CSV =
  "Track URI,Track Name,Artist Name(s),Album Name,Duration (ms)\n" +
  "spotify:track:aaaaaaaaaaaaaaaaaaaaaa,Karma Police,Radiohead,OK Computer,263000\n" +
  "spotify:track:bbbbbbbbbbbbbbbbbbbbbb,Creep,Radiohead,Pablo Honey,238000\n" +
  "spotify:track:cccccccccccccccccccccc,Unreleased Demo,Nobody Knows,,180000\n";

describe("Import from Spotify", () => {
  it("file → matching → review with counts → fix an uncertain song → import → opens the playlist", async () => {
    const { ImportSpotifyView } = await import("./ImportSpotifyView");
    const navigated: unknown[] = [];
    render(<ImportSpotifyView onNavigate={(...a) => navigated.push(a)} />);

    const input = screen.getByLabelText("Spotify playlist export (CSV)") as HTMLInputElement;
    const file = new File([CSV], "Road_trip.csv", { type: "text/csv" });
    Object.defineProperty(input, "files", { value: [file] });
    fireEvent.change(input);

    const summary = await screen.findByLabelText("Import summary", {}, { timeout: 3000 });
    const count = (label: string) => within(summary).getByText(label).nextElementSibling!.textContent;
    expect([count("Matched"), count("Uncertain"), count("Not found")]).toEqual(["1", "1", "1"]);
    expect((screen.getByLabelText("Playlist name") as HTMLInputElement).value).toBe("Road trip");

    // Creep: only a live version (and another artist's song) was found; the live one is the
    // best guess. Search for the studio recording and choose it.
    const creep = within(screen.getByRole("group", { name: "Creep" }));
    expect((creep.getAllByRole("radio")[0] as HTMLInputElement).checked).toBe(true);
    const box = creep.getByLabelText("Search for Creep");
    fireEvent.change(box, { target: { value: "creep studio" } });
    fireEvent.click(creep.getByRole("button", { name: "Search" }));
    const studio = await creep.findByRole("radio", { name: /Radiohead, 3:58/ });
    fireEvent.click(studio);
    await waitFor(() => expect([count("Matched"), count("Uncertain")]).toEqual(["2", "0"]));

    fireEvent.click(screen.getByRole("button", { name: "Import 2 songs" }));
    await waitFor(() => expect(navigated).toEqual([["playlists", 9]]));
    const sent = calls.find((c) => c.command === "playlists_import")!.args.import as {
      name: string; originSource: string; entries: { track: { sourceId: string }; originId: string }[];
    };
    expect(sent.name).toBe("Road trip");
    expect(sent.originSource).toBe("spotify");
    expect(sent.entries.map((e) => [e.track.sourceId, e.originId])).toEqual([
      ["kp", "aaaaaaaaaaaaaaaaaaaaaa"],
      ["creep", "bbbbbbbbbbbbbbbbbbbbbb"],
    ]);
  });

  it("an uncertain match can be listened to before choosing (without choosing it)", async () => {
    const { ImportSpotifyView } = await import("./ImportSpotifyView");
    const { importSession } = await import("../import/importSession");
    importSession.cancel();
    render(<ImportSpotifyView onNavigate={() => {}} />);
    const input = screen.getByLabelText("Spotify playlist export (CSV)") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [new File([CSV], "Road_trip.csv", { type: "text/csv" })] });
    fireEvent.change(input);
    const creep = within(await screen.findByRole("group", { name: "Creep" }, { timeout: 3000 }));

    calls.length = 0;
    fireEvent.click(creep.getByRole("button", { name: "Listen to Creep" })); // TLC's, the second guess
    await waitFor(() => {
      const prepared = calls.filter((c) => c.command === "player_prepare").map((c) => (c.args.track as { sourceId: string }).sourceId);
      expect(prepared).toEqual(["creep-tlc"]);
    });
    // Listening isn't choosing: the best guess stays picked.
    const radios = creep.getAllByRole("radio") as HTMLInputElement[];
    expect([radios[0].checked, radios[1].checked]).toEqual([true, false]);
    importSession.cancel();
  });

  it("a file that can't be read says so, and the same file can be chosen again", async () => {
    const { ImportSpotifyView } = await import("./ImportSpotifyView");
    render(<ImportSpotifyView onNavigate={() => {}} />);
    const input = screen.getByLabelText("Spotify playlist export (CSV)") as HTMLInputElement;
    const unreadable = new File(["x"], "Gone.csv");
    unreadable.text = () => Promise.reject(new DOMException("The object can not be found here.", "NotFoundError"));
    Object.defineProperty(input, "files", { value: [unreadable], configurable: true });
    fireEvent.change(input);
    expect((await screen.findByRole("alert")).textContent).toBe('Couldn\'t read "Gone.csv": The object can not be found here.');
    expect(input.value).toBe(""); // reset, so picking it again is noticed
  });
});
