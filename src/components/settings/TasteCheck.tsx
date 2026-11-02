import { useState } from "react";
import { followStore } from "../../artists/followStore";
import { errorMessage } from "../../lib/errors";
import { evaluateTaste, type Evaluation } from "../../recommendations/evaluate";
import { loadTasteEvents } from "../../recommendations/signals";
import { SettingRow } from "./controls";

const percent = (n: number) => `${Math.round(n * 100)}%`;

/**
 * Settings > Recommendations (Android): how well your taste profile predicts what you play,
 * measured on your own last weeks, with the time-aware model next to all-time totals.
 */
export function TasteCheck() {
  const [result, setResult] = useState<Evaluation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const [events] = await Promise.all([loadTasteEvents(), followStore.load().catch(() => {})]);
      const followed = followStore.getState().artists.map((a) => a.name);
      // Work it out after the button has shown it's busy (it takes a moment on a big history).
      await new Promise((r) => setTimeout(r, 0));
      setResult(evaluateTaste(events, Date.now(), { followed }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const rows: [string, number, number][] | null = result && [
    ["Songs you went back to, in its top 50", result.timeAware.songs, result.allTime.songs],
    ["Artists you played, in its top 10", result.timeAware.artists, result.allTime.artists],
    ...(result.timeAware.skips !== null ? [["Songs you skipped at once, ranked low", result.timeAware.skips, result.allTime.skips ?? 0] as [string, number, number]] : []),
  ];

  return (
    <div className="rounded-xl border border-line">
      <SettingRow label="How well it knows your taste" detail="Checks the last 8 weeks: what your taste profile expected each week, against what you played.">
        <button type="button" disabled={busy} onClick={() => void check()} className="min-h-11 shrink-0 rounded-full bg-raised px-4 text-sm font-medium disabled:opacity-50">
          {busy ? "Checking…" : "Check"}
        </button>
      </SettingRow>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-danger">{error}</p>}
      {result && result.weeks === 0 && <p className="px-4 pb-3 text-sm text-muted">Not enough listening yet to tell. Check again in a few weeks.</p>}
      {rows && result && result.weeks > 0 && (
        <div className="px-4 pb-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted">
                <th className="py-1 text-left font-normal">Over {result.weeks} weeks</th>
                <th className="py-1 text-right font-normal">Now</th>
                <th className="py-1 text-right font-normal">All-time only</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, now, before]) => (
                <tr key={label} className="border-t border-line">
                  <td className="py-1.5 pr-2">{label}</td>
                  <td className="py-1.5 text-right font-medium tabular-nums">{percent(now)}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted">{percent(before)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-muted">Higher is better. "All-time only" is the profile without recent listening, skip timing and searches counted.</p>
        </div>
      )}
    </div>
  );
}
