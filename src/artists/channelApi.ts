import { invoke } from "@tauri-apps/api/core";
import { toSourceError } from "../sources/tauriSource";
import type { ChannelPage } from "../sources/types";

/** Channel pages are kept this long when browsing (going back is instant). */
export const CHANNEL_CACHE_MS = 10 * 60 * 1000;

const pages = new Map<string, { page: ChannelPage; at: number }>();

export const channelApi = {
  /** A channel and its latest uploads. Checks for new uploads pass `fresh` to skip the kept copy. */
  async get(id: string, fresh = true): Promise<ChannelPage> {
    const kept = pages.get(id);
    if (!fresh && kept && Date.now() - kept.at < CHANNEL_CACHE_MS) return kept.page;
    try {
      const page = await invoke<ChannelPage>("source_get_channel", { channelId: id });
      pages.set(id, { page, at: Date.now() });
      return page;
    } catch (e) {
      throw toSourceError(e);
    }
  },
};
