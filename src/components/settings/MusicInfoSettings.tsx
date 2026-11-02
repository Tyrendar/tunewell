import { useEffect, useState, type FormEvent } from "react";
import { isLastfmKey, metadataSettings, useMetadataSettings } from "../../metadata/settings";
import { metadataStore, useMetadata } from "../../metadata/store";
import { SettingRow, Switch } from "./controls";

/**
 * Settings > Music info (Android): looking up genres, moods and similar artists, and your own
 * Last.fm API key. The key stays on this device; without one, only MusicBrainz is asked.
 */
export function MusicInfoSettings() {
  const s = useMetadataSettings();
  const meta = useMetadata();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void metadataSettings.load();
    void metadataStore.load();
  }, []);

  const known = [...meta.byKey.values()].filter((a) => a.fetchedAt !== null).length;
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!isLastfmKey(key)) return setError("A Last.fm API key is 32 characters, letters a–f and digits.");
    setError(null);
    void metadataSettings.set({ lastfmKey: key.trim() }).then(() => setKey(""));
  };

  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      <SettingRow
        label="Look up genres and similar artists"
        detail={`From MusicBrainz and Last.fm, a few at a time in the background. ${known > 0 ? `Known for ${known} artist${known === 1 ? "" : "s"} so far.` : ""}`}
      >
        <Switch label="Look up genres and similar artists" checked={s.enabled} onChange={(enabled) => void metadataSettings.set({ enabled })} />
      </SettingRow>
      <div className="px-4 py-3">
        <p className="text-sm">Last.fm API key</p>
        <p className="mt-0.5 text-xs text-muted">
          {s.lastfmKey
            ? s.lastfmKeyRejected
              ? "Last.fm didn't accept this key. Check it on your Last.fm API account and enter it again."
              : `Saved on this device (ending ${s.lastfmKey.slice(-4)}). Adds tags, moods and similar artists.`
            : "Optional. Your own key (last.fm/api) adds moods, scenes and similar artists to what MusicBrainz knows."}
        </p>
        <form onSubmit={save} className="mt-2 flex gap-2">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={s.lastfmKey ? "New key" : "Paste your API key"}
            aria-label="Last.fm API key"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-base"
          />
          <button type="submit" disabled={!key.trim()} className="min-h-11 rounded-full bg-raised px-4 text-sm font-medium disabled:opacity-50">
            Save
          </button>
          {s.lastfmKey && (
            <button type="button" onClick={() => void metadataSettings.set({ lastfmKey: null })} className="min-h-11 px-2 text-sm text-muted">
              Remove
            </button>
          )}
        </form>
        {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
      </div>
    </div>
  );
}
