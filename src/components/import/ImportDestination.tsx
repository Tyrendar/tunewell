import { formatRelative } from "../../lib/format";

interface ImportDestinationProps {
  name: string;
  onName: (name: string) => void;
  /** A playlist imported earlier from the same place, if any. */
  previous: { name: string; importedAt?: number | null } | null;
  mode: "update" | "new";
  onMode: (mode: "update" | "new") => void;
  /** What updating does, e.g. "songs you matched last time are kept". */
  updateNote: string;
}

/** The new playlist's name, and (for a repeat import) update the earlier one or make a new one. */
export function ImportDestination({ name, onName, previous, mode, onMode, updateNote }: ImportDestinationProps) {
  return (
    <div className="space-y-3">
      <label className="block text-sm">
        <span className="mb-1 block text-muted">Playlist name</span>
        <input
          value={name}
          onChange={(e) => onName(e.target.value)}
          className="w-full max-w-md rounded-lg border border-line bg-raised px-3 py-2 text-sm focus:border-brass focus:outline-none"
        />
      </label>
      {previous && (
        <fieldset className="space-y-1 text-sm">
          <legend className="mb-1 text-muted">You imported this playlist before</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="import-mode" checked={mode === "update"} onChange={() => onMode("update")} />
            Update "{previous.name}" (imported {formatRelative(previous.importedAt ?? 0)}); {updateNote}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="import-mode" checked={mode === "new"} onChange={() => onMode("new")} />
            Import as a new playlist
          </label>
        </fieldset>
      )}
    </div>
  );
}
