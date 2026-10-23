// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../../contracts/lyrics.json";
import { currentLine, describeLyrics, getLyrics, translateMode, type Lyrics } from "../../player/lyrics";
import type { PlayerState } from "../../player/types";
import type { SourceTrack } from "../../sources";
import { LyricsView } from "./LyricsView";

// Rust is faked: lyrics per video id (the subtitles in other languages by "id:lang").
// Translation turns German into "[en] ..." and leaves English alone.
const answers: Record<string, Lyrics | { code: string; message: string }> = {};
const asked: string[] = [];
let translateFails = false;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { sourceId: string; language: string | null; texts: string[]; target: string }) => {
    if (command === "player_translate") {
      asked.push(`translate:${args.target}`);
      if (translateFails) throw { code: "network", message: "couldn't reach Google Translate" };
      const german = args.texts.some((t) => /wach|auf/i.test(t));
      return { lines: args.texts.map((t) => (german && t ? `[${args.target}] ${t}` : t)), language: german ? "de" : "en" };
    }
    if (command !== "player_lyrics") return null;
    const key = args.language ? `${args.sourceId}:${args.language}` : args.sourceId;
    asked.push(key);
    const answer = answers[key];
    if (!answer || "code" in answer) throw answer ?? { code: "not_found", message: "no lyrics or subtitles for this" };
    return answer;
  }),
}));
const seeks: number[] = [];
let playerState: PlayerState;
vi.mock("../../player/usePlayer", () => ({
  usePlayerState: () => playerState,
  playerActions: { seek: async (sec: number) => void seeks.push(sec) },
}));

const track = (id: string): SourceTrack => ({
  source: "youtube", sourceId: id, title: id, artist: "Radiohead", album: null, durationMs: 262_000, artworkUrl: null, sourceUrl: null,
});
const at = (sec: number): PlayerState => ({
  track: null, status: "playing", positionSec: sec, durationSec: 262, volume: 1, muted: false, error: null, buffering: false, bufferedSec: 0, playId: 1,
});
const song: Lyrics = {
  kind: "lyrics", synced: true, source: "Musixmatch", language: null, languages: [],
  lines: [
    { startMs: 0, endMs: 26_700, text: "♪" },
    { startMs: 26_700, endMs: 30_970, text: "Karma police" },
    { startMs: 30_970, endMs: 34_000, text: "Arrest this man" },
  ],
};

beforeEach(() => {
  translateMode.set({ on: false, target: "en" });
  translateFails = false;
  playerState = at(28);
  seeks.length = 0;
  asked.length = 0;
});
afterEach(cleanup);

describe("which line is current", () => {
  it("the last one started; none before the first", () => {
    expect(currentLine(song.lines, 27_000)).toBe(1);
    expect(currentLine(song.lines, 30_970)).toBe(2);
    expect(currentLine(song.lines, 99_000)).toBe(2);
    expect(currentLine(song.lines.slice(1), 100)).toBe(-1);
    expect(currentLine([], 100)).toBe(-1);
  });

  it("says what it shows", () => {
    expect(describeLyrics(song)).toBe("Lyrics · Musixmatch");
    expect(describeLyrics(contract as Lyrics)).toBe("Subtitles · English");
    expect(describeLyrics({ ...song, kind: "captions", source: null })).toBe("Automatic captions");
  });

  it("asks once per song and language, but again after a failure that may pass", async () => {
    answers.cached = song;
    await getLyrics(track("cached"));
    await getLyrics(track("cached"));
    answers.flaky = { code: "network", message: "offline" };
    await expect(getLyrics(track("flaky"))).rejects.toMatchObject({ code: "network" });
    answers.flaky = song;
    await expect(getLyrics(track("flaky"))).resolves.toBe(song);
    expect(asked).toEqual(["cached", "flaky", "flaky"]);
  });
});

describe("lyrics view", () => {
  it("timed lyrics: the current line stands out, and tapping a line plays from there", async () => {
    answers.karma = song;
    render(<LyricsView track={track("karma")} />);
    const list = await screen.findByRole("list", { name: "Lyrics" });
    expect(screen.getByText("Lyrics · Musixmatch")).toBeTruthy();
    const current = list.querySelector('[aria-current="true"]');
    expect(current?.textContent).toBe("Karma police");
    fireEvent.click(within(list).getByRole("button", { name: "Arrest this man" }));
    expect(seeks).toEqual([30.97]);
  });

  it("untimed lyrics are plain text, said to be untimed", async () => {
    answers.plain = { ...song, synced: false, lines: song.lines.map((l) => ({ ...l, startMs: null, endMs: null })) };
    render(<LyricsView track={track("plain")} />);
    const list = await screen.findByRole("list", { name: "Lyrics" });
    await screen.findByText(/not timed/);
    expect(within(list).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("Arrest this man")).toBeTruthy();
  });

  it("subtitles: another language can be picked", async () => {
    answers.talk = contract as Lyrics;
    answers["talk:de"] = { ...(contract as Lyrics), language: "de", source: "German", lines: [{ startMs: 1120, endMs: 5040, text: "Wach auf!" }] };
    playerState = at(2);
    render(<LyricsView track={track("talk")} />);
    await screen.findByText("Hey wake up!");
    fireEvent.change(screen.getByLabelText("Subtitle language"), { target: { value: "de" } });
    await screen.findByText("Wach auf!");
    expect(screen.getByText("Subtitles")).toBeTruthy(); // the picker names the language
  });

  it("translation shows under each line, in time with it", async () => {
    const german: Lyrics = {
      ...song, source: "LyricFind",
      lines: [{ startMs: 0, endMs: 2000, text: "Wach auf" }, { startMs: 2000, endMs: 4000, text: "" }, { startMs: 4000, endMs: 9000, text: "Komm auf" }],
    };
    answers.lied = german;
    playerState = at(5);
    render(<LyricsView track={track("lied")} />);
    const list = await screen.findByRole("list", { name: "Lyrics" });
    fireEvent.click(screen.getByRole("button", { name: "Translate" }));
    await screen.findByText("[en] Komm auf");
    expect(screen.getByText("Translated from German by Google")).toBeTruthy();
    // The current line holds both: the words, then the translation.
    expect(list.querySelector('[aria-current="true"]')?.textContent).toBe("Komm auf[en] Komm auf");
    // Tapping still plays from the line.
    fireEvent.click(within(list).getByRole("button", { name: /Wach auf/ }));
    expect(seeks).toEqual([0]);

    fireEvent.change(screen.getByLabelText("Translate into"), { target: { value: "fr" } });
    await screen.findByText("[fr] Komm auf");
    expect(translateMode.get()).toEqual({ on: true, target: "fr" });

    fireEvent.click(screen.getByRole("button", { name: "Translate" }));
    expect(screen.queryByText("[fr] Komm auf")).toBeNull();
    expect(screen.queryByLabelText("Translate into")).toBeNull();
  });

  it("lines already in the language: nothing to add; a failed translation can be retried", async () => {
    answers.english = song;
    translateMode.set({ on: true });
    render(<LyricsView track={track("english")} />);
    await screen.findByText("Already in English.");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["♪", "Karma police", "Arrest this man"]);
    cleanup();

    answers.subs = { ...(contract as Lyrics), language: "en" };
    render(<LyricsView track={track("subs")} />);
    await screen.findByText("Already in English.");
    expect(asked.filter((a) => a.startsWith("translate"))).toEqual(["translate:en"]); // subtitles named English: not asked
    cleanup();

    translateFails = true;
    answers.lied2 = { ...song, lines: [{ startMs: 0, endMs: 1000, text: "Wach auf" }] };
    render(<LyricsView track={track("lied2")} />);
    await screen.findByText("Couldn't reach Google Translate.");
    translateFails = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await screen.findByText("[en] Wach auf");
  });

  it("nothing to show, or a failure that may pass with a retry", async () => {
    render(<LyricsView track={track("silent")} />);
    await screen.findByText("No lyrics or subtitles for this.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();

    answers.offline = { code: "network", message: "could not reach YouTube Music" };
    render(<LyricsView track={track("offline")} />);
    await screen.findByText("Couldn't reach YouTube for the lyrics.");
    answers.offline = song;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await waitFor(() => expect(screen.getByText("Karma police")).toBeTruthy());
  });
});
