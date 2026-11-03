import type { TagKind } from "../metadata/tags";

/**
 * Genres to pick from on "Your taste", each with a few well-known artists to suggest.
 * `tag` is the genre as music info names it (see metadata/tags), so a liked genre counts
 * toward the same genre in your taste.
 */
export interface GenreChoice {
  tag: string;
  kind: TagKind;
  label: string;
  artists: string[];
}

export const GENRE_CHOICES: GenreChoice[] = [
  { tag: "pop", kind: "genre", label: "Pop", artists: ["Taylor Swift", "Dua Lipa", "The Weeknd", "Billie Eilish", "Sabrina Carpenter", "Harry Styles"] },
  { tag: "hip hop", kind: "genre", label: "Hip hop", artists: ["Kendrick Lamar", "Drake", "Travis Scott", "J. Cole", "Tyler, The Creator", "Kanye West"] },
  { tag: "rock", kind: "genre", label: "Rock", artists: ["Arctic Monkeys", "Queen", "Foo Fighters", "Red Hot Chili Peppers", "Radiohead", "Linkin Park"] },
  { tag: "indie", kind: "genre", label: "Indie", artists: ["Tame Impala", "Phoebe Bridgers", "Mac DeMarco", "The Strokes", "Beach House", "Arcade Fire"] },
  { tag: "alternative", kind: "genre", label: "Alternative", artists: ["Radiohead", "Muse", "Gorillaz", "Twenty One Pilots", "Placebo", "The Cure"] },
  { tag: "electronic", kind: "genre", label: "Electronic", artists: ["Daft Punk", "Aphex Twin", "Fred again..", "Four Tet", "Bonobo", "Jamie xx"] },
  { tag: "house", kind: "genre", label: "House", artists: ["Disclosure", "Peggy Gou", "Calvin Harris", "Kaytranada", "Purple Disco Machine", "Fisher"] },
  { tag: "techno", kind: "genre", label: "Techno", artists: ["Charlotte de Witte", "Amelie Lens", "Richie Hawtin", "Adam Beyer", "Nina Kraviz", "Boris Brejcha"] },
  { tag: "trip hop", kind: "genre", label: "Trip hop", artists: ["Portishead", "Massive Attack", "Morcheeba", "Zero 7", "Tricky", "Lamb"] },
  { tag: "ambient", kind: "genre", label: "Ambient", artists: ["Brian Eno", "Tycho", "Nils Frahm", "Jon Hopkins", "Ólafur Arnalds", "Stars of the Lid"] },
  { tag: "lo-fi", kind: "genre", label: "Lo-fi", artists: ["Nujabes", "J Dilla", "Jinsang", "Idealism", "Kupla", "Tomppabeats"] },
  { tag: "r&b", kind: "genre", label: "R&B", artists: ["SZA", "Frank Ocean", "Daniel Caesar", "H.E.R.", "Brent Faiyaz", "Summer Walker"] },
  { tag: "soul", kind: "genre", label: "Soul", artists: ["Amy Winehouse", "Aretha Franklin", "Marvin Gaye", "Leon Bridges", "Erykah Badu", "Al Green"] },
  { tag: "jazz", kind: "genre", label: "Jazz", artists: ["Miles Davis", "John Coltrane", "Bill Evans Trio", "Chet Baker", "Kamasi Washington", "Ella Fitzgerald"] },
  { tag: "blues", kind: "genre", label: "Blues", artists: ["B.B. King", "Muddy Waters", "Gary Clark Jr.", "Stevie Ray Vaughan", "John Lee Hooker", "Etta James"] },
  { tag: "classical", kind: "genre", label: "Classical", artists: ["Ludovico Einaudi", "Johann Sebastian Bach", "Wolfgang Amadeus Mozart", "Max Richter", "Ludwig van Beethoven", "Frédéric Chopin"] },
  { tag: "soundtrack", kind: "genre", label: "Soundtracks", artists: ["Hans Zimmer", "John Williams", "Ennio Morricone", "Ramin Djawadi", "Joe Hisaishi", "Ludwig Göransson"] },
  { tag: "metal", kind: "genre", label: "Metal", artists: ["Metallica", "System Of A Down", "Iron Maiden", "Slipknot", "Gojira", "Tool"] },
  { tag: "punk", kind: "genre", label: "Punk", artists: ["Green Day", "The Clash", "Ramones", "blink-182", "IDLES", "Bad Religion"] },
  { tag: "folk", kind: "genre", label: "Folk", artists: ["Bon Iver", "Fleet Foxes", "Bob Dylan", "Mumford & Sons", "Iron & Wine", "Nick Drake"] },
  { tag: "country", kind: "genre", label: "Country", artists: ["Morgan Wallen", "Zach Bryan", "Luke Combs", "Chris Stapleton", "Kacey Musgraves", "Johnny Cash"] },
  { tag: "funk", kind: "genre", label: "Funk", artists: ["Prince", "Parliament", "Vulfpeck", "Earth, Wind & Fire", "Chic", "Jamiroquai"] },
  { tag: "reggae", kind: "genre", label: "Reggae", artists: ["Bob Marley & The Wailers", "Damian Marley", "Chronixx", "Peter Tosh", "Toots & The Maytals", "Protoje"] },
  { tag: "latin", kind: "scene", label: "Latin", artists: ["Bad Bunny", "Karol G", "Rosalía", "J Balvin", "Shakira", "Peso Pluma"] },
  { tag: "afrobeats", kind: "genre", label: "Afrobeats", artists: ["Burna Boy", "Wizkid", "Rema", "Tems", "Davido", "Asake"] },
  { tag: "k-pop", kind: "genre", label: "K-pop", artists: ["BTS", "BLACKPINK", "Stray Kids", "NewJeans", "TWICE", "SEVENTEEN"] },
  { tag: "j-pop", kind: "genre", label: "J-pop", artists: ["YOASOBI", "Kenshi Yonezu", "Fujii Kaze", "Ado", "King Gnu", "Hikaru Utada"] },
  { tag: "persian pop", kind: "genre", label: "Persian pop", artists: ["Googoosh", "Ebi", "Mohsen Yeganeh", "Sirvan Khosravi", "Mehdi Yarrahi", "Shadmehr Aghili"] },
  { tag: "persian rap", kind: "genre", label: "Persian rap", artists: ["Hichkas", "Reza Pishro", "Zedbazi", "Sorena", "Yas", "Hiphopologist"] },
  { tag: "persian", kind: "scene", label: "Persian traditional", artists: ["Mohammad Reza Shajarian", "Homayoun Shajarian", "Kayhan Kalhor", "Hossein Alizadeh", "Shahram Nazeri", "Parisa"] },
  { tag: "arabic", kind: "scene", label: "Arabic", artists: ["Fairuz", "Umm Kulthum", "Amr Diab", "Wegz", "Nancy Ajram", "Mashrou' Leila"] },
  { tag: "turkish", kind: "scene", label: "Turkish", artists: ["Sezen Aksu", "Tarkan", "Barış Manço", "Duman", "Mabel Matiz", "Ezhel"] },
];
