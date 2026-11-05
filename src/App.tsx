import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { PlayerBar } from "./components/layout/PlayerBar";
import { QueuePanel } from "./components/queue/QueuePanel";
import { AddToPlaylistDialog } from "./components/playlists/AddToPlaylistDialog";
import { SongInfoDialog } from "./components/tracks/SongInfoDialog";
import { Toasts } from "./components/ui/Toasts";
import { Sidebar } from "./components/layout/Sidebar";
import "./library/useLibrary"; // starts recording plays into the library
import { favoritesStore } from "./favorites/useFavorites";
import { initSettings } from "./settings/init";
import { startSystemIntegration } from "./system";
import { startLogging } from "./system/logging";
import { NavigationContext, type BrowseRef, type MixRef, type ChannelRef, type CollectionRef, type NavigateTarget, type ViewId, type ViewProps } from "./navigation";
import type { ArtistRef } from "./sources/types";
import { FavoritesView } from "./views/FavoritesView";
import { HistoryView } from "./views/HistoryView";
import { HomeView } from "./views/HomeView";
import { LibraryView } from "./views/LibraryView";
import { ArtistView } from "./views/ArtistView";
import { NewReleasesView } from "./views/NewReleasesView";
import { ChannelView } from "./views/ChannelView";
import { CollectionView } from "./views/CollectionView";
import { ImportSpotifyView } from "./views/ImportSpotifyView";
import { ImportYouTubeView } from "./views/ImportYouTubeView";
import { PlaylistsView } from "./views/PlaylistsView";
import { SearchView } from "./views/SearchView";
import { SettingsView } from "./views/SettingsView";
import { MobileShell } from "./components/mobile/MobileShell";
import { platform } from "./platform";
import { connectPageHistory, pushPage } from "./platform/backHistory";
import { followStore } from "./artists/followStore";
import { toast } from "./lib/toasts";
import { SkipNotice } from "./components/player/SkipNotice";
import { exclusions } from "./recommendations/exclusions";

interface Route {
  view: ViewId;
  playlistId?: number;
  artist?: ArtistRef;
  collection?: CollectionRef;
  channel?: ChannelRef;
  browse?: BrowseRef;
  mix?: MixRef;
}

const VIEWS: Partial<Record<ViewId, ComponentType<ViewProps>>> = {
  home: HomeView,
  search: SearchView,
  library: LibraryView,
  artist: ArtistView,
  new: NewReleasesView,
  collection: CollectionView,
  channel: ChannelView,
  import: ImportSpotifyView,
  "import-youtube": ImportYouTubeView,
  favorites: FavoritesView,
  playlists: PlaylistsView,
  history: HistoryView,
  settings: SettingsView,
  // Android only: loaded when first opened, and left out of the Windows build.
  // Android only (built with the equalizer): the Search tab's genres, charts and podcasts.
  ...(__EQUALIZER__ && { shows: lazy(() => import("./views/ShowsView").then((m) => ({ default: m.ShowsView }))) }),
  ...(__EQUALIZER__ && { maker: lazy(() => import("./views/MakerView").then((m) => ({ default: m.MakerView }))) }),
  ...(__EQUALIZER__ && { mix: lazy(() => import("./views/MixView").then((m) => ({ default: m.MixView }))) }),
  ...(__EQUALIZER__ && { taste: lazy(() => import("./views/TasteView").then((m) => ({ default: m.TasteView }))) }),
  ...(__EQUALIZER__ && { browse: lazy(() => import("./views/BrowseView").then((m) => ({ default: m.BrowseView }))) }),
  ...(__EQUALIZER__ && { equalizer: lazy(() => import("./views/EqualizerView").then((m) => ({ default: m.EqualizerView }))) }),
  ...(__EQUALIZER__ && { effects: lazy(() => import("./views/SoundEffectsView").then((m) => ({ default: m.SoundEffectsView }))) }),
};

/**
 * App shell: sidebar | scrolling main area, with the player bar pinned below.
 * The PlayerBar sits outside the view switch, so changing views never
 * unmounts it or interrupts playback.
 */
export default function App() {
  const [route, setRoute] = useState<Route>({ view: "home" });
  const view = route.view;
  const [queueOpen, setQueueOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const View = VIEWS[view] ?? HomeView;

  // Hearts appear everywhere, so favorites load at startup; so does what's left out of the
  // taste profile (every song's menu says).
  useEffect(() => {
    void favoritesStore.load();
    exclusions.load().catch((e) => console.warn("Couldn't read what's left out of the taste profile:", e));
  }, []);

  // New music from followed artists: checked at startup and every few hours while open.
  useEffect(() => {
    const check = () =>
      void followStore.checkIfDue().then((found) => {
        if (found > 0) toast.show(`${found} new ${found === 1 ? "release or upload" : "releases and uploads"} from what you follow. See New releases.`);
      });
    check();
    const timer = setInterval(check, 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  // UI errors and warnings go to the log files too.
  useEffect(() => startLogging(), []);

  // Media keys, Windows media controls, title, notifications, shortcuts, tray.
  useEffect(() => startSystemIntegration(), []);

  // Settings (theme, volume, shuffle/repeat); then the window is shown.
  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    void initSettings().then((s) => (cancelled ? s() : (stop = s)));
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  // Android's back button returns to earlier pages.
  useEffect(() => connectPageHistory<{ route: Route }>({ route: { view: "home" } }, (s) => setRoute(s.route)), []);

  const navigate = (next: ViewId, target?: NavigateTarget) => {
    const nextRoute: Route =
      typeof target === "number"
        ? { view: next, playlistId: target }
        : target && "kind" in target
          ? { view: next, collection: target }
          : target && "channelId" in target
            ? { view: next, channel: target }
            : target && "page" in target
              ? { view: next, browse: target }
              : target && "mixId" in target
                ? { view: next, mix: target }
                : { view: next, artist: target };
    setRoute(nextRoute);
    pushPage({ route: nextRoute });
    mainRef.current?.scrollTo({ top: 0 });
  };

  /** Sub-pages highlight the section they belong to: imports under Playlists, albums/playlists under Search. */
  const section: ViewId = view === "import" || view === "import-youtube" || view === "maker" ? "playlists" : view === "collection" || view === "channel" || view === "browse" ? "search" : view === "mix" ? "home" : view;
  const page = (
    <Suspense fallback={null}>
      <View onNavigate={navigate} playlistId={route.playlistId} artist={route.artist} collection={route.collection} channel={route.channel} browse={route.browse} mix={route.mix} />
    </Suspense>
  );

  if (platform.isTouch) {
    return (
      <NavigationContext.Provider value={navigate}>
        <MobileShell active={section} onNavigate={navigate} mainRef={mainRef}>
          {page}
        </MobileShell>
        <AddToPlaylistDialog />
        <SongInfoDialog />
        <Toasts />
        <SkipNotice />
      </NavigationContext.Provider>
    );
  }

  return (
    <NavigationContext.Provider value={navigate}>
    <div className="grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto]">
      {/* The import pages belong to Playlists. */}
      <Sidebar active={section} onNavigate={navigate} />
      {/* Queue: a column on wide windows, floating over the content on narrow ones. */}
      <div className="relative flex min-h-0 min-w-0">
        <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto px-6 py-8 lg:px-10">
          <div className="mx-auto max-w-6xl">
            {page}
          </div>
        </main>
        {queueOpen && (
          <div className="absolute inset-y-0 right-0 z-30 shadow-2xl shadow-black/50 lg:static lg:shadow-none">
            <QueuePanel onClose={() => setQueueOpen(false)} />
          </div>
        )}
      </div>
      <div className="col-span-2">
        <PlayerBar queueOpen={queueOpen} onToggleQueue={() => setQueueOpen((o) => !o)} />
      </div>
      <AddToPlaylistDialog />
      <SongInfoDialog />
      <Toasts />
      <SkipNotice />
    </div>
    </NavigationContext.Provider>
  );
}
