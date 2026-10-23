import { invoke } from "@tauri-apps/api/core";
import { toSourceError } from "../sources/tauriSource";
import type { ChannelPage, ChannelSort, ChannelUploads } from "../sources/types";

/** Channel pages are kept this long when browsing (going back is instant). */
export const CHANNEL_CACHE_MS = 10 * 60 * 1000;

const pages = new Map<string, { page: ChannelPage; at: number }>();

export const channelApi = {
  /** A channel and its first uploads in `sort` order. Checks for new uploads pass `fresh` to skip the kept copy. */
  async get(id: string, fresh = true, sort: ChannelSort = "newest"): Promise<ChannelPage> {
    const key = `${id}:${sort}`;
    const kept = pages.get(key);
    if (!fresh && kept && Date.now() - kept.at < CHANNEL_CACHE_MS) return kept.page;
    try {
      const page = await invoke<ChannelPage>("source_get_channel", { channelId: id, sort });
      pages.set(key, { page, at: Date.now() });
      return page;
    } catch (e) {
      throw toSourceError(e);
    }
  },

  /** The next page of uploads (`token`: the page before's `more`). */
  async more(id: string, name: string, token: string): Promise<ChannelUploads> {
    try {
      return await invoke<ChannelUploads>("source_channel_uploads", { channelId: id, name, token });
    } catch (e) {
      throw toSourceError(e);
    }
  },
};
