import { useState } from "react";
import { followStore } from "../../artists/followStore";
import { errorMessage } from "../../lib/errors";
import { contextTagsOf } from "../../recommendations/connectContext";
import { evaluateTaste, type Evaluation } from "../../recommendations/evaluate";
import { learning, type Learned, type RecOrigin } from "../../recommendations/learning";
import { tagLabel } from "../../metadata/tags";
import { loadTasteEvents } from "../../recommendations/signals";
import { useRecommendations } from "../../recommendations/store";
import { metadataStore } from "../../metadata/store";
import { SettingRow } from "./controls";

const percent = (n: number) => `${Math.round(n * 100)}%`;

/**
 * Settings > Recommendations (Android): how well your taste profile predicts what you play,
 * measured on your own last weeks, with the time-aware model next to all-time totals.
 */
export function TasteCheck() {
  const [result, setResult] = useState<Evaluation | null>(null);
  const [learned, setLearned] = useState<Learned | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const genreFit = useRecommendations().recs?.genreFit;

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const [events] = await Promise.all([loadTasteEvents(), followStore.load().catch(() => {}), learning.load(), metadataStore.load().catch(() => {})]);
      setLearned(learning.learned());
      const followed = followStore.getState().artists.map((a) => a.name);
      // Work it out after the button has shown it's busy (it takes a moment on a big history).
      await new Promise((r) => setTimeout(r, 0));
      setResult(evaluateTaste(events, Date.now(), { followed, tagsOf: contextTagsOf }));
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
          {result.context && (
            <p className="mt-2 text-sm">
              Time of day: of the songs you went back to, {percent(result.context.with)} were in its top 50 for that time of day
              <span className="text-muted"> ({percent(result.context.without)} without it)</span>.
            </p>
          )}
        </div>
      )}
      {genreFit !== undefined && (
        <p className="border-t border-line px-4 py-3 text-sm">
          "Recommended for you" matches your mix of genres {percent(genreFit)}
          <span className="text-muted"> (as far as the genres of its artists are known)</span>.
        </p>
      )}
      {learned && <LearnedSummary learned={learned} />}
    </div>
  );
}

const ORIGIN_NAMES: Record<RecOrigin, string> = {
  radio: "Songs like ones you love",
  crowd: "What listeners of your songs play",
  familiar: "Your artists",
  similar: "Similar artists",
  explore: "Exploring",
  genre: "Genre sections",
  moment: "For this time of day",
  discovery: "Discovery shuffle",
};

/** What's been learned from how recommendations went: per kind, and genres of new music. */
function LearnedSummary({ learned }: { learned: Learned }) {
  const sources = (Object.entries(learned.bySource) as [RecOrigin, NonNullable<Learned["bySource"][RecOrigin]>][])
    .filter(([, s]) => s.seen >= 1)
    .sort((a, b) => b[1].rate - a[1].rate);
  const tags = Object.entries(learned.byTag).sort((a, b) => b[1].weight - a[1].weight);
  const liked = tags.filter(([, t]) => t.weight > 1.1).slice(0, 3);
  const not = tags.filter(([, t]) => t.weight < 0.9).slice(-3);
  if (learned.seen < 1) {
    return <p className="border-t border-line px-4 py-3 text-sm text-muted">Nothing learned from recommendations yet: play a few from Home or Discovery shuffle.</p>;
  }
  return (
    <div className="border-t border-line px-4 py-3 text-sm">
      <p className="font-medium">Learned from your recommendations</p>
      <p className="mt-0.5 text-xs text-muted">How often you take to each kind (played or saved, not skipped); kinds you take to come up more.</p>
      <ul className="mt-2 space-y-1">
        {sources.map(([origin, s]) => (
          <li key={origin} className="flex justify-between gap-3">
            <span>{ORIGIN_NAMES[origin]}</span>
            <span className="tabular-nums text-muted">{percent(s.rate)}</span>
          </li>
        ))}
      </ul>
      {(liked.length > 0 || not.length > 0) && (
        <p className="mt-2 text-xs text-muted">
          {liked.length > 0 && <>New music you take to: {liked.map(([t]) => tagLabel(t)).join(", ")}. </>}
          {not.length > 0 && <>Less so: {not.map(([t]) => tagLabel(t)).join(", ")}.</>}
        </p>
      )}
      <p className="mt-2 text-xs text-muted">
        "Recommended for you" now has {learned.mix.adjacent + learned.mix.explore} of {learned.mix.familiar + learned.mix.adjacent + learned.mix.explore} songs from artists new to you.
      </p>
    </div>
  );
}
