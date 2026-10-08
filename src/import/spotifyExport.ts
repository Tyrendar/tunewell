import { parseCsv } from "./csv";
import type { ImportedPlaylist, ImportedTrack } from "./types";

/**
 * Reads a Spotify playlist exported as CSV (Exportify and similar tools). This is the
 * only Spotify-specific code in the app: it turns the file into a neutral ImportedPlaylist.
 */

/** Column names used by the export tools, in order of preference (matched case-insensitively). */
const COLUMNS = {
  title: ["track name", "name", "title", "song", "track"],
  artists: ["artist name(s)", "artist names", "artist name", "artist(s)", "artists", "artist"],
  album: ["album name", "album"],
  duration: ["track duration (ms)", "duration (ms)", "duration_ms", "duration"],
  uri: ["track uri", "spotify uri", "uri", "spotify id", "spotify - id", "track id", "id"],
} as const;

export class ExportError extends Error {}

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;

/** "spotify:track:ID", "https://open.spotify.com/track/ID?si=…" or a bare id → the id. */
function spotifyTrackId(value: string): string | null {
  const v = value.trim();
  const fromUri = v.match(/^spotify:track:([A-Za-z0-9]{22})$/);
  if (fromUri) return fromUri[1];
  const fromUrl = v.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/);
  if (fromUrl) return fromUrl[1];
  return SPOTIFY_ID.test(v) ? v : null;
}

/** Milliseconds from "262000" or "4:22". */
function durationMs(value: string): number | null {
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) || null;
  const clock = v.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (clock) return ((Number(clock[1] ?? 0) * 60 + Number(clock[2])) * 60 + Number(clock[3])) * 1000;
  return null;
}

/** "Track_Name_2024.csv" → "Track Name 2024". */
export function playlistNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]*$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return base || "Imported playlist";
}

export function readSpotifyExport(text: string, fileName: string): ImportedPlaylist {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new ExportError("The file is empty.");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const column = (names: readonly string[]) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const at = {
    title: column(COLUMNS.title),
    artists: column(COLUMNS.artists),
    album: column(COLUMNS.album),
    duration: column(COLUMNS.duration),
    uri: column(COLUMNS.uri),
  };
  if (at.title < 0 || at.artists < 0) {
    throw new ExportError("This doesn't look like a Spotify playlist export: it needs \"Track Name\" and \"Artist Name(s)\" columns.");
  }

  const tracks: ImportedTrack[] = [];
  const skipped: ImportedPlaylist["skipped"] = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (index: number) => (index >= 0 ? (r[index] ?? "").trim() : "");
    const title = cell(at.title);
    const uri = cell(at.uri);
    const row = i + 2; // as numbered in a spreadsheet (header is row 1)
    if (uri.startsWith("spotify:episode:")) {
      skipped.push({ row, title: title || uri, reason: "a podcast episode, not a song" });
      return;
    }
    if (!title) {
      skipped.push({ row, title: uri || `row ${row}`, reason: "no song title" });
      return;
    }
    tracks.push({
      // Local files (spotify:local:…) have no Spotify id but can still be matched by name.
      originId: uri ? spotifyTrackId(uri) : null,
      title,
      artists: cell(at.artists).split(/[,;]/).map((a) => a.trim()).filter(Boolean),
      album: cell(at.album) || null,
      durationMs: at.duration >= 0 ? durationMs(cell(at.duration)) : null,
    });
  });
  if (tracks.length === 0) throw new ExportError("No songs found in this file.");

  const name = playlistNameFromFile(fileName);
  return { source: "spotify", originId: name.toLowerCase(), name, tracks, skipped };
}
