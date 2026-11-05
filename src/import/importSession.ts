import { useSyncExternalStore } from "react";
import { errorMessage } from "../lib/errors";
import { toSourceTrack } from "../library/types";
import type { PlaylistSummary } from "../playlists/types";
import type { SourceTrack } from "../sources";
import { importApi, type ImportApi, type PreviousImport } from "./importApi";
import { rankCandidates, searchQuery, type MatchStatus, type ScoredCandidate } from "./matcher";
import { readSpotifyExport } from "./spotifyExport";
import type { ImportedPlaylist, ImportedTrack } from "./types";

/** Candidates shown per song when choosing by hand. */
const SHOWN_CANDIDATES = 5;

export interface ImportRow {
  song: ImportedTrack;
  /** How the automatic match went ("pending" until searched; "failed" if searching failed). */
  status: MatchStatus | "pending" | "failed";
  candidates: ScoredCandidate[];
  /** What will be imported for this song (null: skipped). */
  chosen: SourceTrack | null;
  /** The user picked (or skipped) this one themselves. */
  decided: boolean;
  /** Matched by the previous import of this playlist (no search needed). */
  reused: boolean;
  error: string | null;
}

export interface ImportState {
  phase: "idle" | "reading" | "matching" | "review" | "saving" | "done";
  playlist: ImportedPlaylist | null;
  rows: ImportRow[];
  /** Songs looked at so far while matching. */
  done: number;
  /** A problem with the file or the import as a whole. */
  error: string | null;
  /** Reading a link failed (the error goes with the link box, not the file's). */
  linkFailed?: boolean;
  /** The link being (or last) read, kept in its box after a failure. */
  link?: string;
  previous: PreviousImport | null;
  /** Update the earlier import of this playlist, or make a new one. */
  mode: "update" | "new";
  name: string;
  result: PlaylistSummary | null;
}

const INITIAL: ImportState = {
  phase: "idle", playlist: null, rows: [], done: 0, error: null, previous: null, mode: "new", name: "", result: null,
};

/** Counts for the preview. A song decided by hand counts as matched (or not found, if skipped). */
export function summarize(rows: ImportRow[]) {
  let matched = 0;
  let uncertain = 0;
  let notFound = 0;
  for (const r of rows) {
    if (r.decided || r.status === "matched") r.chosen ? matched++ : notFound++;
    else if (r.status === "uncertain") uncertain++;
    else if (r.status !== "pending") notFound++;
  }
  return { matched, uncertain, notFound, importing: rows.filter((r) => r.chosen).length };
}

export function createImportSession(api: ImportApi, retryDelayMs = 2000) {
  let state = INITIAL;
  let run = 0; // bumps on cancel/reset: an old matching loop stops at its next step
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ImportState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const setRow = (i: number, patch: Partial<ImportRow>) => {
    const rows = [...state.rows];
    rows[i] = { ...rows[i], ...patch };
    set({ rows });
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function searchOnce(query: string): Promise<SourceTrack[]> {
    try {
      return await api.search(query);
    } catch (first) {
      const code = (first as { code?: string }).code;
      if (code !== "network" && code !== "timeout") throw first;
      await wait(retryDelayMs); // a brief network problem: try once more
      return api.search(query);
    }
  }

  async function match(mine: number) {
    for (let i = 0; i < state.rows.length; i++) {
      if (mine !== run) return;
      const row = state.rows[i];
      if (row.status === "pending") {
        try {
          const found = await searchOnce(searchQuery(row.song));
          if (mine !== run) return;
          const { status, ranked } = rankCandidates(row.song, found);
          setRow(i, {
            status,
            candidates: ranked.slice(0, SHOWN_CANDIDATES),
            // Uncertain: start with the best guess picked; the user can change it.
            chosen: status === "notFound" ? null : ranked[0].track,
          });
        } catch (e) {
          if (mine !== run) return;
          setRow(i, { status: "failed", error: errorMessage(e) });
        }
      }
      set({ done: i + 1 });
    }
    if (mine === run) set({ phase: "review" });
  }

  /** Reads the playlist (`read`), then matches its songs; for a `link`, "reading" shows meanwhile (it takes a moment). */
  async function startWith(read: () => Promise<ImportedPlaylist>, link?: string) {
    const mine = ++run;
    const reading = link !== undefined;
    if (reading) set({ ...INITIAL, phase: "reading", link });
    let playlist: ImportedPlaylist;
    try {
      playlist = await read();
    } catch (e) {
      if (mine === run) set({ ...INITIAL, error: errorMessage(e), linkFailed: reading, link });
      return;
    }
    if (mine !== run) return;
    let previous: PreviousImport | null = null;
    try {
      previous = await api.previousImport(playlist.source, playlist.originId);
    } catch {
      // Not knowing about an earlier import only means it won't be offered for updating.
    }
    if (mine !== run) return;
    const reuse = new Map((previous?.matches ?? []).map((m) => [m.originId, toSourceTrack(m.track)]));
    const rows: ImportRow[] = playlist.tracks.map((song) => {
      const earlier = song.originId ? reuse.get(song.originId) : undefined;
      return earlier
        ? { song, status: "matched", candidates: [{ track: earlier, score: 1 }], chosen: earlier, decided: false, reused: true, error: null }
        : { song, status: "pending", candidates: [], chosen: null, decided: false, reused: false, error: null };
    });
    set({
      ...INITIAL,
      phase: "matching",
      playlist,
      rows,
      previous,
      mode: previous ? "update" : "new",
      name: previous ? previous.name : playlist.name,
    });
  await match(mine);
}

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Reads an exported playlist file and starts matching its songs. */
    async start(text: string, fileName: string) {
      return startWith(() => Promise.resolve(readSpotifyExport(text, fileName)));
    },

    /** Reads a playlist by link (Android: a Spotify link) and starts matching its songs. */
    async startFromLink(link: string) {
      if (!api.readLink) return;
      return startWith(() => api.readLink!(link), link);
    },

    /** Picks a candidate for a song (or null to skip it). */
    choose(index: number, track: SourceTrack | null) {
      setRow(index, { chosen: track, decided: true });
    },

    /** Searches again for one song with the user's own words. */
    async searchAgain(index: number, query: string) {
      const row = state.rows[index];
      setRow(index, { error: null });
      try {
        const found = await api.search(query);
        const { ranked } = rankCandidates(row.song, found);
        setRow(index, { candidates: ranked.slice(0, SHOWN_CANDIDATES), status: row.status === "failed" ? "notFound" : row.status });
      } catch (e) {
        setRow(index, { error: errorMessage(e) });
      }
    },

    setName: (name: string) => set({ name }),
    setMode: (mode: ImportState["mode"]) => set({ mode, name: mode === "update" && state.previous ? state.previous.name : state.playlist?.name ?? state.name }),

    /** Creates (or updates) the playlist from the chosen songs, in the playlist's order. */
    async confirm() {
      const playlist = state.playlist;
      if (!playlist || state.phase !== "review") return;
      const entries = state.rows.filter((r) => r.chosen).map((r) => ({ track: r.chosen!, originId: r.song.originId }));
      set({ phase: "saving", error: null });
      try {
        const result = await api.importPlaylist({
          name: state.name.trim() || playlist.name,
          originSource: playlist.source,
          originId: playlist.originId,
          entries,
          replacePlaylistId: state.mode === "update" && state.previous ? state.previous.id : null,
        });
        set({ phase: "done", result });
      } catch (e) {
        set({ phase: "review", error: errorMessage(e) });
      }
    },

    /** Stops (during matching) or abandons the import; nothing is saved. */
    cancel() {
      run++;
      set(INITIAL);
    },
  };
}

export type ImportSession = ReturnType<typeof createImportSession>;

export const importSession = createImportSession(importApi);

export function useImportState() {
  return useSyncExternalStore(importSession.subscribe, importSession.getState);
}
