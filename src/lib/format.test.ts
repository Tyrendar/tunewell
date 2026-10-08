import { describe, expect, it } from "vitest";
import { hueFromString } from "../components/ui/Artwork";
import { formatBytes, formatDay, formatDuration, formatDurationMs, formatRelative, formatTimeOfDay, sameDay } from "./format";

describe("formatDuration", () => {
  it("formats minutes and hours", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(262)).toBe("4:22");
    expect(formatDuration(3723)).toBe("1:02:03");
  });
  it("is safe on bad input", () => {
    expect(formatDuration(-1)).toBe("0:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
  });
  it("formats milliseconds, leaving unknown blank", () => {
    expect(formatDurationMs(262_000)).toBe("4:22");
    expect(formatDurationMs(null)).toBe("");
    expect(formatDurationMs(0)).toBe("");
  });
});

describe("hueFromString", () => {
  it("is stable and in range", () => {
    expect(hueFromString("rU9wbh7xWhY")).toBe(hueFromString("rU9wbh7xWhY"));
    for (const s of ["", "a", "rU9wbh7xWhY", "zzzzzzzzzzzzzzzzzzzz"]) {
      const h = hueFromString(s);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
    }
  });
});

describe("formatRelative", () => {
  const now = new Date(2026, 9, 5, 12, 0, 0).getTime();
  const ago = (s: number) => formatRelative(now - s * 1000, now);
  it("uses friendly recent ranges", () => {
    expect(ago(5)).toBe("just now");
    expect(ago(5 * 60)).toBe("5 min ago");
    expect(ago(3 * 3600)).toBe("3 h ago");
    expect(ago(30 * 3600)).toBe("yesterday");
    expect(ago(4 * 86400)).toBe("4 days ago");
  });
  it("falls back to a date, with the year only when it differs", () => {
    expect(ago(20 * 86400)).not.toMatch(/2026/);
    expect(formatRelative(new Date(2024, 2, 4).getTime(), now)).toMatch(/2024/);
  });
  it("treats future timestamps (clock skew) as now", () => {
    expect(formatRelative(now + 60_000, now)).toBe("just now");
  });
});

describe("formatDay", () => {
  const now = new Date(2026, 9, 5, 9, 0).getTime(); // Monday 5 Oct 2026, 09:00
  it("names recent days", () => {
    expect(formatDay(new Date(2026, 9, 5, 0, 30).getTime(), now)).toBe("Today");
    expect(formatDay(new Date(2026, 9, 4, 23, 59).getTime(), now)).toBe("Yesterday");
    expect(formatDay(new Date(2026, 9, 1, 12).getTime(), now)).toMatch(/Thursday/);
  });
  it("uses a date beyond a week, with the year only when different", () => {
    expect(formatDay(new Date(2026, 8, 1).getTime(), now)).not.toMatch(/2026/);
    expect(formatDay(new Date(2025, 8, 1).getTime(), now)).toMatch(/2025/);
  });
  it("groups by calendar day, not 24-hour windows", () => {
    // 23:50 yesterday is 'Yesterday' even though it's only 9 hours ago.
    expect(formatDay(new Date(2026, 9, 4, 23, 50).getTime(), now)).toBe("Yesterday");
    expect(sameDay(new Date(2026, 9, 5, 0, 1).getTime(), new Date(2026, 9, 5, 23, 59).getTime())).toBe(true);
  });
  it("formats a time of day", () => {
    expect(formatTimeOfDay(new Date(2026, 9, 5, 14, 5).getTime())).toMatch(/(14|2):05/);
  });
});

describe("formatBytes", () => {
  it("picks a readable unit", () => {
    expect(formatBytes(0)).toBe("0 KB");
    expect(formatBytes(512 * 1024)).toBe("512 KB");
    expect(formatBytes(212 * 1024 ** 2)).toBe("212 MB");
    expect(formatBytes(1.44 * 1024 ** 3)).toBe("1.4 GB");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2 GB");
    expect(formatBytes(15.6 * 1024 ** 3)).toBe("16 GB");
  });
});
