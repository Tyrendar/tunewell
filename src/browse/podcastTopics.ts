/**
 * Podcast categories to browse. YouTube Music has no podcast charts by category, and its
 * search ranks shows by how well a name matches, not by how popular they are: so each
 * category lists well-known shows by name first, then others its search words find.
 */
export interface PodcastTopic {
  id: string;
  title: string;
  /** What to search for. */
  query: string;
  /** Popular shows in it, looked up by name (those YouTube Music has are listed first). */
  shows: string[];
  color: string;
}

export const PODCAST_TOPICS: PodcastTopic[] = [
  { id: "history", title: "History", query: "history podcast", color: "#8c5a2b",
    shows: ["The Rest Is History", "Dan Carlin's Hardcore History", "History Extra", "American History Tellers", "Fall of Civilizations", "Our Fake History", "Lore"] },
  { id: "true-crime", title: "True crime", query: "true crime podcast", color: "#7a1f2b",
    shows: ["Crime Junkie", "Morbid", "Rotten Mango", "Serial", "Murder, Mystery & Makeup", "MrBallen Podcast", "Casefile"] },
  { id: "educational", title: "Educational", query: "educational podcast", color: "#1f6f5c",
    shows: ["Stuff You Should Know", "TED Talks Daily", "Huberman Lab", "Freakonomics Radio", "Hidden Brain", "Radiolab", "Lex Fridman Podcast"] },
  { id: "science", title: "Science", query: "science podcast", color: "#2b4c9c",
    shows: ["The Rest Is Science", "StarTalk", "Science Vs", "Radiolab", "Unexplainable", "The Infinite Monkey Cage"] },
  { id: "comedy", title: "Comedy", query: "comedy podcast", color: "#c2410c",
    shows: ["SmartLess", "Conan O'Brien Needs a Friend", "Call Her Daddy", "Theo Von This Past Weekend", "Bad Friends", "Two Hot Takes"] },
  { id: "news", title: "News & politics", query: "news politics podcast", color: "#374151",
    shows: ["The Daily", "The Rest Is Politics", "Pod Save America", "Up First", "The Ezra Klein Show", "Global News Podcast"] },
  { id: "business", title: "Business", query: "business podcast", color: "#0f766e",
    shows: ["The Diary Of A CEO", "How I Built This", "Acquired", "Planet Money", "My First Million", "All-In Podcast"] },
  { id: "society", title: "Society & culture", query: "society culture podcast", color: "#7c3aed",
    shows: ["This American Life", "The Joe Rogan Experience", "Armchair Expert", "Modern Wisdom", "The Moth", "99% Invisible"] },
  { id: "technology", title: "Technology", query: "technology podcast", color: "#1d4ed8",
    shows: ["Lex Fridman Podcast", "Hard Fork", "Waveform: The MKBHD Podcast", "Darknet Diaries", "Decoder with Nilay Patel", "The Vergecast"] },
  { id: "health", title: "Health & fitness", query: "health fitness podcast", color: "#15803d",
    shows: ["Huberman Lab", "The Peter Attia Drive", "Feel Better, Live More", "ZOE Science & Nutrition", "The Mel Robbins Podcast", "On Purpose with Jay Shetty"] },
  { id: "sports", title: "Sports", query: "sports podcast", color: "#b45309",
    shows: ["The Bill Simmons Podcast", "New Heights", "The Overlap", "Stick to Football", "Club Shay Shay", "Pardon My Take"] },
  { id: "stories", title: "Stories & fiction", query: "fiction storytelling podcast", color: "#9d174d",
    shows: ["The Moth", "Welcome to Night Vale", "Snap Judgment", "LeVar Burton Reads", "The Magnus Archives", "Unwell"] },
  { id: "arts", title: "Arts", query: "arts podcast", color: "#a21caf",
    shows: ["99% Invisible", "The Moth", "Song Exploder", "Broken Record", "Articles of Interest"] },
  { id: "film", title: "TV & film", query: "movies tv podcast", color: "#be123c",
    shows: ["The Rewatchables", "Blank Check", "Office Ladies", "The Big Picture", "Kermode & Mayo's Take"] },
  { id: "music", title: "Music", query: "music podcast", color: "#4338ca",
    shows: ["Song Exploder", "Switched On Pop", "Broken Record", "Rick Beato", "Questlove Supreme", "Disgraceland"] },
  { id: "religion", title: "Religion & spirituality", query: "spirituality podcast", color: "#6b4f2b",
    shows: ["The Bible in a Year", "On Being with Krista Tippett", "Tara Brach", "The Bible Project", "Super Soul Podcast"] },
  { id: "kids", title: "Kids & family", query: "kids family podcast", color: "#0e7490",
    shows: ["Wow in the World", "Brains On!", "Circle Round", "Story Pirates", "But Why"] },
  { id: "self", title: "Self-improvement", query: "self improvement podcast", color: "#4d7c0f",
    shows: ["The Mel Robbins Podcast", "The Diary Of A CEO", "On Purpose with Jay Shetty", "The Tim Ferriss Show", "Modern Wisdom", "Ten Percent Happier"] },
];
