// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../contracts/search_result.json";

// Only the Rust side is faked; the views, stores, queue and player are the real ones.
const calls: { command: string; args: unknown }[] = [];
let settingsSetFails = false;
const SETTINGS = {
  minimizeToTray: false, notifyOnSongChange: true, startMinimized: false, theme: "dark", defaultVolume: 80,
  shuffleOnStart: "off", repeatOnStart: "off", lastShuffle: false, lastRepeat: "off",
};
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: unknown) => {
    calls.push({ command, args });
    switch (command) {
      case "source_search_all":
        return { songs: contract, artists: [], albums: [], playlists: [] };
      case "player_prepare":
        return new Promise(() => {}); // still preparing: enough to see what was asked for
      case "settings_get":
        return SETTINGS;
      case "settings_set": {
        if (settingsSetFails) throw { code: "database", message: "database is locked" };
        const { name, value } = args as { name: string; value: unknown };
        return { ...SETTINGS, [name]: value };
      }
      case "cache_get_info":
        return { dir: "C:\\cache", isDefault: true, maxBytes: 2 ** 31, usedBytes: 0, fileCount: 0, partialBytes: 0, expireDays: 30, playlistInUseDays: 90, protectedCount: 0, protectedBytes: 0 };
      case "log_dir":
        return "C:\\logs";
      default:
        return [];
    }
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("search to playback", () => {
  it("type, see results, pick one with the keyboard, and that song is asked for", async () => {
    const { SearchView } = await import("./SearchView");
    render(<SearchView />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Karma Police" } });
    const row = await screen.findByRole("option", {}, { timeout: 2000 }); // after the typing pause
    expect(row.textContent).toContain("Karma Police");
    expect(calls.filter((c) => c.command.startsWith("source_search"))).toEqual([{ command: "source_search_all", args: { query: "Karma Police" } }]);

    const list = screen.getByRole("listbox", { name: "Search results" });
    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.focus(list); // Tab into the list: the first row is selected
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(calls.some((c) => c.command === "player_prepare")).toBe(true));
    const prepare = calls.find((c) => c.command === "player_prepare")!;
    expect((prepare.args as { track: { sourceId: string } }).track.sourceId).toBe("1uYWYWPc9HU");
  });
});

describe("settings", () => {
  it("a switch saves exactly that setting; a failed save flips it back and says why", async () => {
    const { settingsStore } = await import("../settings/settingsStore");
    const { Toasts } = await import("../components/ui/Toasts");
    const { SettingsView } = await import("./SettingsView");
    await settingsStore.load();
    render(
      <>
        <SettingsView />
        <Toasts />
      </>,
    );
    const notifications = screen.getByRole("switch", { name: "Song notifications" });
    expect(notifications.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(notifications);
    await waitFor(() => expect(calls.some((c) => c.command === "settings_set")).toBe(true));
    expect(calls.find((c) => c.command === "settings_set")!.args).toEqual({ name: "notifyOnSongChange", value: false });
    await waitFor(() => expect(notifications.getAttribute("aria-checked")).toBe("false"));

    settingsSetFails = true;
    const tray = screen.getByRole("switch", { name: "Minimize to tray" });
    fireEvent.click(tray);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't save the setting: database is locked"));
    expect(tray.getAttribute("aria-checked")).toBe("false");
    settingsSetFails = false;
  });
});
