import type { ReactNode } from "react";
import { ApplicationSettings } from "../components/settings/ApplicationSettings";
import { MusicInfoSettings } from "../components/settings/MusicInfoSettings";
import { PlaybackSettings } from "../components/settings/PlaybackSettings";
import { ShuffleSettings } from "../components/settings/ShuffleSettings";
import { StorageSettings } from "../components/settings/StorageSettings";
import { useNavigate } from "../navigation";
import { TasteCheck } from "../components/settings/TasteCheck";
import { TasteSettings } from "../components/settings/TasteSettings";
import { TroubleshootingSettings } from "../components/settings/TroubleshootingSettings";
import { PageHeader } from "../components/ui/PageHeader";
import { platform } from "../platform";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`settings-${id}`}>
      <h2 id={`settings-${id}`} className="mb-3 font-display text-lg font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Android: the genres you like and artists you follow, edited on "Your taste". */
function YourTasteLink() {
  const navigate = useNavigate();
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">Genres and artists you like</p>
        <p className="text-xs text-muted">They count along with what you play.</p>
      </div>
      <button type="button" onClick={() => navigate("taste")} className="shrink-0 rounded-full bg-raised px-4 py-2 text-sm font-medium hover:bg-line">
        Edit
      </button>
    </div>
  );
}

export function SettingsView() {
  return (
    <>
      <PageHeader title="Settings" />
      <p className="mb-8 max-w-xl text-sm text-muted">Settings are stored only on this {platform.deviceName}.</p>
      <div className="max-w-2xl space-y-10">
        <Section id="playback" title="Playback">
          <PlaybackSettings />
        </Section>
        {platform.isAndroid && (
          <Section id="shuffle" title="Shuffle">
            <ShuffleSettings />
          </Section>
        )}
        <Section id="recommendations" title="Recommendations">
          <div className="space-y-4">
            {platform.isAndroid && <YourTasteLink />}
            <TasteSettings />
            {platform.isAndroid && <TasteCheck />}
          </div>
        </Section>
        {platform.isAndroid && (
          <Section id="music-info" title="Music info">
            <MusicInfoSettings />
          </Section>
        )}
        <Section id="storage" title="Storage">
          <StorageSettings />
        </Section>
        <Section id="application" title="Application">
          <ApplicationSettings />
        </Section>
        <Section id="troubleshooting" title="Troubleshooting">
          <TroubleshootingSettings />
        </Section>
      </div>
    </>
  );
}
