import { describe, expect, it } from "vitest";
import { kindOf, normalizeTag } from "../metadata/tags";
import { GENRE_CHOICES } from "./genreChoices";

describe("genres to pick", () => {
  it("are named as music info names them, so liking one counts toward the same genre", () => {
    for (const g of GENRE_CHOICES) {
      expect(normalizeTag(g.tag), g.tag).toBe(g.tag);
      expect(kindOf(g.tag), g.tag).toBe(g.kind);
    }
  });

  it("each suggests a few artists, and no genre is listed twice", () => {
    expect(new Set(GENRE_CHOICES.map((g) => g.tag)).size).toBe(GENRE_CHOICES.length);
    for (const g of GENRE_CHOICES) expect(g.artists.length, g.tag).toBeGreaterThanOrEqual(4);
  });
});
