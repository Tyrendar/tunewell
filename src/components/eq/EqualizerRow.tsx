import { useEq } from "../../audio/eqStore";
import { useNavigate } from "../../navigation";
import { SettingRow } from "../settings/controls";

/** Settings > Playback: the equalizer's state, and the way to it (Android). */
export function EqualizerRow() {
  const navigate = useNavigate();
  const eq = useEq();
  return (
    <SettingRow label="Equalizer" detail={eq.enabled ? `On · ${eq.mode === "simple" ? "Simple" : "Advanced"}` : "Off"}>
      <button
        type="button"
        onClick={() => navigate("equalizer")}
        className="shrink-0 rounded-full border border-line px-4 py-1.5 text-sm hover:border-brass"
      >
        Open
      </button>
    </SettingRow>
  );
}
