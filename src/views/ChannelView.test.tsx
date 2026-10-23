// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import channelPage from "../../contracts/channel_page.json";
import type { ChannelPage, ChannelUpload } from "../sources/types";

// Only Rust is faked: each order has two pages of uploads.
// A channel per test: pages are kept a while.
const KURZ = channelPage.id;
const OTHER = "UCaaaaaaaaaaaaaaaaaaaaaa";
const THIRD = "UCbbbbbbbbbbbbbbbbbbbbbb";
const upload = (id: string, title: string): ChannelUpload => ({ ...(channelPage.uploads[0] as ChannelUpload), sourceId: id, title });
const pageOf = (sort: string, titles: string[], more: string | null): ChannelPage => ({
  ...(channelPage as ChannelPage), sort: sort as ChannelPage["sort"], more,
  uploads: titles.map((t) => upload(`${sort}-${t}`.padEnd(11, "x").slice(0, 11), `${sort}: ${t}`)),
});
const calls: { command: string; args: Record<string, unknown> }[] = [];
let failMore = 0;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    if (command.startsWith("source_")) calls.push({ command, args });
    if (command === "source_get_channel") return pageOf(args.sort as string, ["one", "two"], `${args.sort}-page2`);
    if (command === "source_channel_uploads") {
      if (failMore > 0) {
        failMore--;
        throw { code: "network", message: "couldn't reach YouTube" };
      }
      const sort = (args.token as string).split("-")[0];
      return { uploads: pageOf(sort, ["two", "three"], null).uploads, more: null }; // "two" moved pages: shown once
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {}, warn: async () => {}, error: async () => {} }));

// The end of the list "comes into view" when a test says so.
let reachEnd: (() => void) | null = null;
class FakeObserver {
  constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    reachEnd = () => this.seen([{ isIntersecting: true }]);
  }
  disconnect() {}
}
beforeEach(() => {
  calls.length = 0;
  failMore = 0;
  reachEnd = null;
  vi.stubGlobal("IntersectionObserver", undefined); // the button, unless a test scrolls
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const shown = async (text: string) => waitFor(() => expect(screen.getByRole("region", { name: /uploads/i }).textContent).toContain(text));

describe("channel page", () => {
  it("newest first, then oldest or most popular first; more loads at the end of the list", async () => {
    const { ChannelView } = await import("./ChannelView");
    render(<ChannelView onNavigate={() => {}} channel={{ channelId: KURZ, name: "Kurzgesagt" }} />);
    await shown("newest: one");
    expect(calls).toEqual([{ command: "source_get_channel", args: { channelId: KURZ, sort: "newest" } }]);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Load more" })));
    await shown("newest: three");
    expect(calls[1]).toEqual({ command: "source_channel_uploads", args: { channelId: KURZ, name: channelPage.name, token: "newest-page2" } });
    const region = screen.getByRole("region", { name: "Latest uploads" });
    expect(region.textContent!.match(/newest: two/g)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull(); // the end

    fireEvent.change(screen.getByLabelText("Sort uploads"), { target: { value: "oldest" } });
    await shown("oldest: one");
    expect(calls.at(-1)).toEqual({ command: "source_get_channel", args: { channelId: KURZ, sort: "oldest" } });
    expect(screen.getByRole("region", { name: "Uploads" }).textContent).not.toContain("newest:");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(channelPage.name); // the header stays

    fireEvent.change(screen.getByLabelText("Sort uploads"), { target: { value: "popular" } });
    await shown("popular: two");
  });

  it("scrolling to the end of the list loads the next page", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const { ChannelView } = await import("./ChannelView");
    render(<ChannelView onNavigate={() => {}} channel={{ channelId: OTHER, name: "Kurzgesagt" }} />);
    await shown("newest: one");
    expect(calls).toHaveLength(1);
    await act(async () => reachEnd!());
    await shown("newest: three");
    expect(calls.map((c) => c.command)).toEqual(["source_get_channel", "source_channel_uploads"]);
  });

  it("a page that fails to load can be tried again", async () => {
    failMore = 1;
    const { ChannelView } = await import("./ChannelView");
    render(<ChannelView onNavigate={() => {}} channel={{ channelId: THIRD, name: "Kurzgesagt" }} />);
    await shown("newest: one");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Load more" })));
    await screen.findByText(/Couldn't load more/);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await shown("newest: three");
  });
});
