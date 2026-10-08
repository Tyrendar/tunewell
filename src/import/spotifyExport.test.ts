import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";
import { ExportError, playlistNameFromFile, readSpotifyExport } from "./spotifyExport";

describe("CSV", () => {
  it("handles quotes, commas and line breaks in fields, doubled quotes, CRLF, BOM, blank lines", () => {
    const text = '\ufeffa,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n\r\n1,,3\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["x, y", 'say "hi"', "two\nlines"],
      ["1", "", "3"],
    ]);
  });
  it("a last line without a line end is kept", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

// Real header layouts of the two Exportify versions (watsonbox and pavelkomarov).
const WATSONBOX =
  '"Track URI","Track Name","Artist URI(s)","Artist Name(s)","Album URI","Album Name","Album Artist URI(s)","Album Artist Name(s)","Album Release Date","Album Image URL","Disc Number","Track Number","Track Duration (ms)","Track Preview URL","Explicit","Popularity","ISRC","Added By","Added At"\n' +
  '"spotify:track:63OQupATfueTdZMWTxW03A","Karma Police","spotify:artist:4Z8W4fKeB5YxbusRsdQVPb","Radiohead","spotify:album:6dVIqQ8qmQ5GBnJ9shOYGE","OK Computer","spotify:artist:4Z8W4fKeB5YxbusRsdQVPb","Radiohead","1997-05-28","","1","6","263986","","false","80","GBAYE9700133","","2024-01-01T00:00:00Z"\n' +
  '"spotify:track:0DiWol3AO6WpXZgp0goxAV","One More Time","x","Daft Punk,Pharrell Williams","x","Discovery","x","Daft Punk","2001","","1","1","320357","","false","80","","",""\n';
const PAVEL =
  "Track URI,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms),Popularity,Explicit,Added By,Added At,Genres\n" +
  "spotify:track:63OQupATfueTdZMWTxW03A,Karma Police,OK Computer,Radiohead,1997-05-28,263986,80,false,,,alternative rock\n" +
  "spotify:local:Some+Artist:Album:My+Demo:200,My Demo,,Some Artist,,200000,0,false,,,\n" +
  "spotify:episode:5ZRdgI2wYfY3BHCqUtnSuW,The Daily,,,,,,,,,\n" +
  ",,,,,,,,,,\n";

describe("Spotify export", () => {
  it("reads the exportify.app layout", () => {
    const p = readSpotifyExport(WATSONBOX, "Road_trip.csv");
    expect(p).toMatchObject({ source: "spotify", name: "Road trip", originId: "road trip", skipped: [] });
    expect(p.tracks).toEqual([
      { originId: "63OQupATfueTdZMWTxW03A", title: "Karma Police", artists: ["Radiohead"], album: "OK Computer", durationMs: 263986 },
      { originId: "0DiWol3AO6WpXZgp0goxAV", title: "One More Time", artists: ["Daft Punk", "Pharrell Williams"], album: "Discovery", durationMs: 320357 },
    ]);
  });

  it("reads the exportify.net layout; keeps local files, skips episodes and empty rows", () => {
    const p = readSpotifyExport(PAVEL, "Mix.csv");
    expect(p.tracks.map((t) => [t.title, t.originId])).toEqual([
      ["Karma Police", "63OQupATfueTdZMWTxW03A"],
      ["My Demo", null], // a local file: no Spotify id, but matchable by name
    ]);
    expect(p.skipped).toEqual([
      { row: 4, title: "The Daily", reason: "a podcast episode, not a song" },
      { row: 5, title: "row 5", reason: "no song title" },
    ]);
  });

  it("other tools' plain headings work too (any order, any case), with m:ss durations", () => {
    const p = readSpotifyExport("Artist name,TRACK NAME,Album,Duration\nRadiohead,Lucky,OK Computer,4:19\n", "x.csv");
    expect(p.tracks[0]).toEqual({ originId: null, title: "Lucky", artists: ["Radiohead"], album: "OK Computer", durationMs: 259000 });
  });

  it("explains files it can't use", () => {
    expect(() => readSpotifyExport("", "x.csv")).toThrow(ExportError);
    expect(() => readSpotifyExport("Name,Price\nBread,2\n", "x.csv")).toThrow(/Track Name/);
    expect(() => readSpotifyExport("Track Name,Artist Name(s)\n", "x.csv")).toThrow(/No songs/);
  });

  it("names the playlist after the file", () => {
    expect(playlistNameFromFile("Liked_Songs.csv")).toBe("Liked Songs");
    expect(playlistNameFromFile("  .csv")).toBe("Imported playlist");
  });
});
