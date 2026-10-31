import { createContext, useContext } from "react";
import type { ArtistRef } from "./sources/types";
import type { ComponentType } from "react";
import {
  HeartIcon,
  HistoryIcon,
  HomeIcon,
  LibraryIcon,
  PlaylistIcon,
  SearchIcon,
  SettingsIcon,
  SparkleIcon,
} from "./components/ui/icons";

/**
 * The app's top-level views. Navigation is plain state (no router):
 * a desktop app has no address bar, so URL routing adds a dependency
 * without adding capability at this stage.
 */
export type ViewId = "home" | "search" | "library" | "favorites" | "playlists" | "history" | "settings" | "import" | "import-youtube" | "artist" | "new" | "collection" | "channel" | "equalizer" | "effects";

/** A public playlist or an album on the music source, browsed without importing. */
export interface CollectionRef {
  kind: "playlist" | "album";
  id: string;
  title: string;
}

/** A YouTube channel (podcasts, audiobooks, video essays, ...). */
export interface ChannelRef {
  channelId: string;
  name: string;
}

/** Where to go within a view: a playlist (by id), an artist, a source playlist/album, or a channel. */
export type NavigateTarget = number | ArtistRef | CollectionRef | ChannelRef;

/** Props every view receives. */
export interface ViewProps {
  /** Go to a view; for "playlists" optionally one playlist, for "artist" which artist. */
  onNavigate: (view: ViewId, target?: NavigateTarget) => void;
  /** Set when a single playlist is open. */
  playlistId?: number;
  /** Set on the artist page. */
  artist?: ArtistRef;
  /** Set on a source playlist / album page. */
  collection?: CollectionRef;
  /** Set on a channel page. */
  channel?: ChannelRef;
}

/** Navigation for components deep in the page (artist names in lists, the player bar...). */
export const NavigationContext = createContext<ViewProps["onNavigate"]>(() => {});
export const useNavigate = () => useContext(NavigationContext);

export interface NavItem {
  id: ViewId;
  label: string;
  icon: ComponentType<{ size?: number }>;
}

export const PRIMARY_NAV: NavItem[] = [
  { id: "home", label: "Home", icon: HomeIcon },
  { id: "search", label: "Search", icon: SearchIcon },
  { id: "new", label: "New releases", icon: SparkleIcon },
];

export const LIBRARY_NAV: NavItem[] = [
  { id: "library", label: "Library", icon: LibraryIcon },
  { id: "favorites", label: "Favorites", icon: HeartIcon },
  { id: "playlists", label: "Playlists", icon: PlaylistIcon },
  { id: "history", label: "History", icon: HistoryIcon },
];

export const FOOTER_NAV: NavItem[] = [{ id: "settings", label: "Settings", icon: SettingsIcon }];
