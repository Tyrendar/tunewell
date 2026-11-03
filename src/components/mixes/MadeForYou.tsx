import { useMixes } from "../../mixes/store";
import { useNavigate } from "../../navigation";
import { Shelf } from "../home/Shelves";
import { MixCover } from "./MixCover";

/** Home (Android): Daily Mixes, Discover Weekly, Release Radar, On Repeat and genre mixes. */
export function MadeForYou() {
  const navigate = useNavigate();
  const { mixes, making, loaded } = useMixes();
  if (!loaded || (mixes.length === 0 && !making)) return null;
  return (
    <Shelf title="Made for you" subtitle="Mixes of what you love and music new to you">
      {mixes.length === 0
        ? Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="w-40 shrink-0 p-2" aria-hidden="true">
              <div className="aspect-square w-full animate-pulse rounded-lg bg-raised" />
              <div className="mt-3 h-3 w-3/4 animate-pulse rounded bg-raised" />
            </li>
          ))
        : mixes.map((m) => (
            <li key={m.id} className="w-40 shrink-0">
              {/* Named by aria-label: a visually hidden span would sit outside the scrolling shelf and widen the page. */}
              <button type="button" aria-label={`${m.title}. ${m.description}`} onClick={() => navigate("mix", { mixId: m.id })}
                className="w-full rounded-xl p-2 text-left transition-colors hover:bg-raised">
                <MixCover mix={m} className="w-full rounded-lg" />
                <span className="mt-2 line-clamp-2 text-xs text-muted">{m.description}</span>
              </button>
            </li>
          ))}
    </Shelf>
  );
}
