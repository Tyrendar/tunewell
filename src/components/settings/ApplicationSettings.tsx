import { toast } from "../../lib/toasts";
import { settingsStore, useSettings, type Settings, type ThemeSetting } from "../../settings/settingsStore";
import { SHORTCUTS } from "../../system/shortcuts";
import { SelectBox, SettingRow, Switch } from "./controls";
import { errorMessage } from "../../lib/errors";
import { platform } from "../../platform";

const SWITCHES: { name: "startMinimized" | "minimizeToTray" | "notifyOnSongChange"; label: string; detail: string }[] = [
  ...(platform.hasTray
    ? [
        { name: "startMinimized", label: "Start minimized", detail: "Open in the system tray (or minimized, if there's no tray)." },
        { name: "minimizeToTray", label: "Minimize to tray", detail: "Minimizing hides Tunewell to the system tray; click the tray icon to bring it back." },
      ] as const
    : []),
  ...(platform.hasSongNotifications
    ? [{ name: "notifyOnSongChange", label: "Song notifications", detail: "Show a notification when a song starts while Tunewell is in the background." }] as const
    : []),
];

const THEMES = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", `Match ${platform.osName}`],
] as const satisfies readonly (readonly [ThemeSetting, string])[];

export async function saveSetting<K extends keyof Settings>(name: K, value: Settings[K]) {
  try {
    await settingsStore.set(name, value);
  } catch (e) {
    toast.show(`Couldn't save the setting: ${errorMessage(e)}`, "error");
  }
}

/** Settings > Application: startup, tray, notifications, theme, and the keyboard shortcuts. */
export function ApplicationSettings() {
  const settings = useSettings();
  return (
    <div className="space-y-6">
      <div className="divide-y divide-line rounded-xl border border-line">
        {SWITCHES.map((o) => (
          <SettingRow key={o.name} label={o.label} detail={o.detail}>
            <Switch
              label={o.label}
              checked={settings?.[o.name] ?? false}
              disabled={!settings}
              onChange={(v) => void saveSetting(o.name, v)}
            />
          </SettingRow>
        ))}
        <SettingRow label="Theme" detail={`Match ${platform.osName} follows the light/dark mode in ${platform.osName} settings.`}>
          <SelectBox
            label="Theme"
            value={settings?.theme ?? "dark"}
            options={THEMES}
            disabled={!settings}
            onChange={(v) => void saveSetting("theme", v)}
          />
        </SettingRow>
      </div>

      {platform.hasKeyboardShortcuts && <div>
        <h3 className="mb-2 text-sm font-medium">Keyboard shortcuts</h3>
        <dl className="divide-y divide-line rounded-xl border border-line text-sm">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="flex justify-between gap-4 px-4 py-2">
              <dt className="text-muted">{s.action}</dt>
              <dd>
                <kbd className="rounded bg-raised px-2 py-0.5 font-sans text-xs">{s.keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>}
    </div>
  );
}
