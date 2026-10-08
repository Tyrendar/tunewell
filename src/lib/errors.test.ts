import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("reads every shape an error arrives in", () => {
    expect(errorMessage(new Error("disk full"))).toBe("disk full");
    expect(errorMessage({ code: "database", message: "database is locked" })).toBe("database is locked"); // from Rust
    expect(errorMessage("IPC closed")).toBe("IPC closed");
    expect(errorMessage({ weird: 1 })).toBe('{"weird":1}');
    expect(errorMessage(undefined)).toBe("undefined");
  });
});
