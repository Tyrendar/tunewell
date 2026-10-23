import { describe, expect, it } from "vitest";
import { errorMessage, plainMessage } from "./errors";

describe("errorMessage", () => {
  it("reads every shape an error arrives in", () => {
    expect(errorMessage(new Error("disk full"))).toBe("disk full");
    expect(errorMessage({ code: "database", message: "database is locked" })).toBe("database is locked"); // from Rust
    expect(errorMessage("IPC closed")).toBe("IPC closed");
    expect(errorMessage({ weird: 1 })).toBe('{"weird":1}');
    expect(errorMessage(undefined)).toBe("undefined");
  });
});

describe("plainMessage (phones)", () => {
  it("puts technical messages in plain words", () => {
    expect(plainMessage("unexpected response from YouTube Music")).toBe("the service didn't answer properly; try again in a moment");
    expect(plainMessage("the library isn't ready yet")).toBe("Tunewell is still starting; try again in a moment");
    expect(plainMessage("task 24 panicked at src/db.rs")).toMatch(/^something went wrong on this device/);
    expect(plainMessage("database is locked", "database")).toMatch(/^something went wrong on this device/);
    expect(plainMessage("whatever", "network")).toMatch(/^no internet connection/);
    expect(plainMessage("read timed out")).toMatch(/^it took too long/);
  });

  it("keeps messages already meant for people", () => {
    expect(plainMessage("The cache limit must be at least 100 MB.", "invalid_request")).toBe("The cache limit must be at least 100 MB.");
    expect(plainMessage("That playlist is private")).toBe("That playlist is private");
  });
});
