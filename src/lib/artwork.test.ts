import { describe, expect, it } from "vitest";
import { artworkFor } from "./artwork";

describe("artworkFor", () => {
  const both = { artworkUrl: "L", thumbnailUrl: "S" };
  it("picks the requested size and falls back to the other", () => {
    expect(artworkFor(both, "small")).toEqual({ url: "S", fallback: "L" });
    expect(artworkFor(both, "large")).toEqual({ url: "L", fallback: "S" });
  });
  it("uses whatever exists when one size is missing (older data)", () => {
    expect(artworkFor({ artworkUrl: "L" }, "small")).toEqual({ url: "L", fallback: null });
    expect(artworkFor({ artworkUrl: null, thumbnailUrl: "S" }, "large")).toEqual({ url: "S", fallback: null });
  });
  it("no artwork at all, or both the same", () => {
    expect(artworkFor({ artworkUrl: null }, "large")).toEqual({ url: null, fallback: null });
    expect(artworkFor({ artworkUrl: "X", thumbnailUrl: "X" }, "small")).toEqual({ url: "X", fallback: null });
  });
});
