// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

// The Rust side, as seen from the UI: settings and saved state load, everything else is a no-op.
const calls: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    calls.push(command);
    if (command === "settings_get") {
      return {
        minimizeToTray: false, notifyOnSongChange: true, startMinimized: false, theme: "dark", defaultVolume: 80,
        shuffleOnStart: "off", repeatOnStart: "off", lastShuffle: false, lastRepeat: "off",
      };
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

describe("startup", () => {
  it("tells Rust the UI is ready without waiting for animation frames (they never run in a hidden window)", async () => {
    // A hidden window: animation frames never fire.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const { initSettings } = await import("./init");
    const done = initSettings();
    const ready = await Promise.race([done.then(() => "ready"), new Promise((r) => setTimeout(() => r("stuck"), 1000))]);
    expect(ready).toBe("ready");
    expect(calls).toContain("app_ready");
    expect(calls.indexOf("settings_get")).toBeLessThan(calls.indexOf("app_ready"));
  });
});
