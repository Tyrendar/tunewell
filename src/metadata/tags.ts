/**
 * What MusicBrainz and Last.fm tags mean. Raw tags are crowd-sourced and noisy ("Hip-Hop",
 * "hiphop", "seen live", "favourite", "90s", the artist's own name): here they are
 * normalized to one spelling, sorted into kinds, and weighed.
 *
 *  - genre: rap, trip hop, persian rap (subgenres know their parent: persian rap → rap → hip hop)
 *  - scene: where or what language the music is from (persian, french, bristol)
 *  - mood: what it feels like (dark, melancholic, aggressive)
 *  - era: when (90s)
 *
 * A "persian rap" tag is both a genre and, implicitly, the persian scene. Everything else
 * (opinions, collections, chart names) is left out.
 */

export type TagKind = "genre" | "scene" | "mood" | "era";

export interface Tag {
  tag: string;
  kind: TagKind;
  /** Where it came from: musicbrainz, lastfm, user (your correction), inferred. */
  source: string;
  /** 0..1: how strongly it applies. */
  weight: number;
}

/** A tag as the music service sends it. */
export interface RawTag {
  name: string;
  count: number;
  source: string;
  /** MusicBrainz's curated genre list (more reliable than free tags). */
  genre?: boolean;
}

/** Spellings of the same thing → one name. */
const ALIASES: Record<string, string> = {
  hiphop: "hip hop",
  "hip hop music": "hip hop",
  "rap music": "rap",
  rnb: "r&b",
  "r and b": "r&b",
  "rhythm and blues": "r&b",
  "r n b": "r&b",
  "contemporary r&b": "r&b",
  electronica: "electronic",
  triphop: "trip hop",
  "lo fi": "lo-fi",
  lofi: "lo-fi",
  "k pop": "k-pop",
  kpop: "k-pop",
  "j pop": "j-pop",
  "post punk": "post-punk",
  "drum n bass": "drum and bass",
  dnb: "drum and bass",
  "d&b": "drum and bass",
  // Iranian and Persian, in all the ways it's tagged
  iranian: "persian",
  iran: "persian",
  farsi: "persian",
  "persian music": "persian",
  "iranian music": "persian",
  "persian hip hop": "persian rap",
  "iranian hip hop": "persian rap",
  "iranian rap": "persian rap",
  "farsi rap": "persian rap",
  "rap farsi": "persian rap",
  "rap e farsi": "persian rap",
  "persian hiphop": "persian rap",
  "iranian pop": "persian pop",
  "farsi pop": "persian pop",
  "iranian rock": "persian rock",
  "iranian trap": "persian trap",
  "farsi trap": "persian trap",
  "iranian underground": "persian underground",
  // moods
  melancholy: "melancholic",
  "sad songs": "sad",
  chillout: "chill",
  "chill out": "chill",
  relaxing: "chill",
  relax: "chill",
  dreamy: "dreamy",
  "dark ambient": "dark ambient", // a genre, not the mood "dark"
};

/** Words that name where music is from, or its language. */
const SCENES = new Set([
  "persian", "arabic", "turkish", "kurdish", "afghan", "tajik", "armenian", "azerbaijani", "french", "german",
  "italian", "spanish", "latin", "brazilian", "portuguese", "japanese", "korean", "chinese", "russian", "british",
  "uk", "american", "swedish", "norwegian", "finnish", "danish", "dutch", "polish", "greek", "indian", "pakistani",
  "african", "nigerian", "jamaican", "canadian", "australian", "irish", "scottish", "mexican", "colombian",
  "bristol", "berlin", "detroit", "chicago", "london", "manchester", "tehran", "paris", "new york", "atlanta",
]);

const MOODS = new Set([
  "dark", "melancholic", "sad", "aggressive", "angry", "chill", "mellow", "atmospheric", "dreamy", "energetic",
  "happy", "romantic", "emotional", "epic", "calm", "upbeat", "haunting", "gloomy", "moody", "nostalgic",
  "hypnotic", "sensual", "uplifting", "ethereal", "intense", "introspective", "groovy", "bittersweet", "eerie",
  "brooding", "soothing", "playful", "rebellious", "raw", "cinematic", "dramatic", "lonely", "hopeful",
]);

/** Genre words: a free tag counts as a genre only if it is (or ends in) one of these. */
const GENRE_ROOTS = [
  "rock", "pop", "rap", "hip hop", "metal", "jazz", "electronic", "house", "techno", "trap", "folk", "indie", "soul",
  "punk", "ambient", "wave", "core", "step", "hop", "blues", "r&b", "funk", "disco", "classical", "country", "reggae",
  "drill", "grime", "lo-fi", "alternative", "experimental", "psychedelic", "trance", "dub", "garage", "emo", "shoegaze",
  "grunge", "gospel", "swing", "bossa nova", "samba", "salsa", "flamenco", "fado", "chanson", "k-pop", "j-pop",
  "afrobeat", "afrobeats", "dancehall", "reggaeton", "edm", "idm", "breakbeat", "drum and bass", "jungle", "downtempo",
  "chillwave", "vaporwave", "synth", "post-punk", "post-rock", "math rock", "noise", "industrial", "goth", "darkwave",
  "singer-songwriter", "acoustic", "orchestral", "soundtrack", "score", "opera", "instrumental", "underground",
  "boom bap", "phonk", "cloud rap", "conscious", "mahraganat", "arabesque", "ghazal", "sufi", "qawwali", "bandari",
];

/** Roots that are parts of words ("trip hop", "darkwave"), not genres of their own. */
const FRAGMENTS = new Set(["hop", "wave", "core", "step", "synth", "underground", "conscious", "score"]);

/** Parents of genres that don't show theirs in the name (persian rap → rap is found by the name). */
const PARENTS: Record<string, string> = {
  rap: "hip hop",
  trap: "hip hop",
  drill: "hip hop",
  grime: "hip hop",
  "boom bap": "hip hop",
  "cloud rap": "hip hop",
  phonk: "hip hop",
  "trip hop": "electronic",
  techno: "electronic",
  house: "electronic",
  ambient: "electronic",
  downtempo: "electronic",
  dubstep: "electronic",
  "drum and bass": "electronic",
  synthwave: "electronic",
  idm: "electronic",
  breakbeat: "electronic",
  trance: "electronic",
  "indie rock": "rock",
  "alternative rock": "rock",
  "post-punk": "rock",
  "post-rock": "rock",
  shoegaze: "rock",
  grunge: "rock",
  punk: "rock",
  metal: "rock",
  "indie pop": "pop",
  "dream pop": "pop",
  "synth pop": "pop",
  "k-pop": "pop",
  "j-pop": "pop",
  "neo soul": "soul",
  "r&b": "soul",
};

/** Not about the music: opinions, collections, listening habits, charts. */
const JUNK = new Set([
  "seen live", "favorites", "favourites", "favorite", "favourite", "favorite songs", "my favorite", "love", "loved",
  "awesome", "beautiful", "best", "cool", "amazing", "good", "great", "spotify", "albums i own", "check out", "all",
  "under 2000 listeners", "female vocalists", "male vocalists", "female vocalist", "male vocalist", "vocal", "music",
  "songs", "radio", "youtube", "fip", "british invasion", "classic", "legend", "genius", "masterpiece",
]);

const MAX_TAG_LENGTH = 40;

/** One spelling: lowercase, dashes and underscores as spaces, single spaces, aliases applied. */
export function normalizeTag(raw: string): string {
  const base = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[_/]+/g, " ")
    .replace(/(?<=\w)-(?=\w)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return ALIASES[base] ?? ALIASES[base.replace(/ /g, "")] ?? base;
}

/** What a (normalized) tag is, or null when it isn't about the music. */
export function kindOf(tag: string, artistName?: string): TagKind | null {
  if (!tag || tag.length > MAX_TAG_LENGTH || JUNK.has(tag)) return null;
  if (artistName && tag === normalizeTag(artistName)) return null; // an artist tagged with their own name
  if (/^\d{4}$/.test(tag)) return null; // a year: when it was tagged, usually
  if (/^(\d0s|(1[89]|20)\d0s)$/.test(tag)) return "era";
  if (SCENES.has(tag)) return "scene";
  if (MOODS.has(tag)) return "mood";
  if (PARENTS[tag] || isGenreLike(tag)) return "genre";
  return null;
}

function isGenreLike(tag: string): boolean {
  return GENRE_ROOTS.some((root) => tag === root || tag.endsWith(" " + root) || tag.endsWith(root));
}

/** The scene in a genre's name ("persian rap" → "persian"). */
export function sceneOf(genre: string): string | null {
  const first = genre.split(" ")[0];
  return SCENES.has(first) && first !== genre ? first : null;
}

/** The mood in a genre's name ("dark trap" → "dark"). */
export function moodOf(genre: string): string | null {
  const first = genre.split(" ")[0];
  return MOODS.has(first) && first !== genre ? first : null;
}

/** The genre one level up: "persian rap" → "rap" → "hip hop" → null. */
export function parentGenre(genre: string): string | null {
  if (PARENTS[genre]) return PARENTS[genre];
  const words = genre.split(" ");
  for (let i = 1; i < words.length; i++) {
    const rest = words.slice(i).join(" ");
    if (PARENTS[rest] || (!FRAGMENTS.has(rest) && isGenreLike(rest))) return rest;
  }
  return null;
}

/** All the genres above this one, nearest first. */
export function ancestors(genre: string): string[] {
  const out: string[] = [];
  for (let g = parentGenre(genre); g && !out.includes(g) && out.length < 6; g = parentGenre(g)) out.push(g);
  return out;
}

/**
 * The weakest tag kept: both providers list dozens, mostly faint (one person's vote on
 * MusicBrainz, a handful on Last.fm), and those say little about the artist.
 */
const MIN_WEIGHT = 0.25;

/**
 * A lookup's raw tags → the artist's (or song's) tags: normalized, sorted into kinds, weighed
 * 0..1 (relative to the strongest from the same source), one entry per tag and source.
 */
export function interpret(raw: RawTag[], artistName?: string): Tag[] {
  const bySource = new Map<string, RawTag[]>();
  for (const r of raw) bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);
  const out = new Map<string, Tag>();
  const put = (t: Tag) => {
    const id = `${t.tag}\n${t.source}`;
    const had = out.get(id);
    if (!had || had.weight < t.weight) out.set(id, t);
  };
  for (const [source, list] of bySource) {
    const max = Math.max(1, ...list.map((r) => r.count));
    for (const r of list) {
      const tag = normalizeTag(r.name);
      let kind = kindOf(tag, artistName);
      // MusicBrainz's genre list is curated: anything on it is a genre, whatever it's called.
      if (!kind && r.genre && tag && !JUNK.has(tag)) kind = "genre";
      if (!kind) continue;
      const share = r.count / max;
      // MusicBrainz has few votes per artist: the square root keeps a genre with half the top
      // votes strong. A curated genre counts for more than a free tag with the same votes.
      const weight = source === "musicbrainz" ? (r.genre ? 1 : 0.7) * Math.sqrt(share) : share;
      if (weight < MIN_WEIGHT) continue;
      put({ tag, kind, source, weight: round(weight) });
      // "persian rap" is also the persian scene; "dark trap" is also dark.
      const scene = kind === "genre" ? sceneOf(tag) : null;
      if (scene) put({ tag: scene, kind: "scene", source, weight: round(weight * 0.8) });
      const mood = kind === "genre" ? moodOf(tag) : null;
      if (mood) put({ tag: mood, kind: "mood", source, weight: round(weight * 0.6) });
    }
  }
  return [...out.values()].sort((a, b) => b.weight - a.weight);
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Persian letters (not in Arabic): پ چ ژ گ, and the Persian forms of yeh and kaf. */
const PERSIAN_SCRIPT = /[پچژگیک]/;

/** Clues that need no lookup: a name in Persian script means Persian music. */
export function inferredFromName(name: string): Tag[] {
  return PERSIAN_SCRIPT.test(name) ? [{ tag: "persian", kind: "scene", source: "inferred", weight: 0.7 }] : [];
}

/** Country (MusicBrainz, ISO code) → scene, where it says something about the music. */
const COUNTRY_SCENES: Record<string, string> = { IR: "persian", AF: "afghan", TJ: "tajik", TR: "turkish", KR: "korean", JP: "japanese", BR: "brazilian" };

export function inferredFromCountry(country: string | null | undefined): Tag[] {
  const scene = country ? COUNTRY_SCENES[country.toUpperCase()] : undefined;
  return scene ? [{ tag: scene, kind: "scene", source: "inferred", weight: 0.6 }] : [];
}

/** How a tag reads in the app: "persian rap" → "Persian rap", "r&b" → "R&B". */
export function tagLabel(tag: string): string {
  const special: Record<string, string> = { "r&b": "R&B", "k-pop": "K-pop", "j-pop": "J-pop", edm: "EDM", idm: "IDM", uk: "UK" };
  if (special[tag]) return special[tag];
  return tag.charAt(0).toUpperCase() + tag.slice(1);
}
