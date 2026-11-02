import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../lib/errors";
import { toast } from "../../lib/toasts";
import { lookUpArtist } from "../../metadata/connect";
import { metadataStore, styleOf, useMetadata, type ArtistTag } from "../../metadata/store";
import { tagLabel } from "../../metadata/tags";
import { useBackToClose } from "../../platform/backHistory";
import { CloseIcon } from "../ui/icons";

/** Tags shown on the page at most (the rest are in Edit). */
const SHOWN = 6;
const SHOWN_MIN = 0.25;

/**
 * An artist's style and genres (Android), under their name: "Dark · Persian rap", then the
 * main tags. Edit opens your corrections: remove a tag that's wrong, add one that's missing.
 */
export function ArtistGenres({ name, titles }: { name: string; titles: string[] }) {
  useMetadata(); // re-render as lookups and corrections come in
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    void metadataStore.load();
    lookUpArtist(name, titles);
  }, [name]); // eslint-disable-line react-hooks/exhaustive-deps -- once per artist

  const tags = metadataStore.tagsOf(name);
  const style = styleOf(tags);
  const shown = tags.filter((t) => t.weight >= SHOWN_MIN).slice(0, SHOWN);

  return (
    <div className="mt-2">
      {style && <p className="text-sm font-medium text-brass">{style}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {shown.map((t) => (
          <span key={t.tag} className="rounded-full bg-raised px-2.5 py-0.5 text-xs text-muted" title={describe(t)}>
            {tagLabel(t.tag)}
          </span>
        ))}
        <button type="button" onClick={() => setEditing(true)} className="min-h-8 rounded-full px-2.5 text-xs text-muted underline">
          {tags.length > 0 ? "Edit genres" : "Add genres"}
        </button>
      </div>
      {editing && <GenreEditor name={name} tags={tags} onClose={() => setEditing(false)} />}
    </div>
  );
}

const describe = (t: ArtistTag) =>
  `${t.kind}${t.from.includes("you") ? ", added by you" : t.from.includes("similar") ? ", from similar artists" : t.from.includes("inferred") ? ", from the name or country" : ""}`;

function GenreEditor({ name, tags, onClose }: { name: string; tags: ArtistTag[]; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useBackToClose(true, onClose);

  const change = async (tag: string, on: boolean) => {
    setBusy(true);
    try {
      await metadataStore.correct(name, tag, on);
      return true;
    } catch (e) {
      toast.show(errorMessage(e), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && (await change(text, true))) setText("");
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Genres of ${name}`}
        className="max-h-[85vh] overflow-y-auto overscroll-contain rounded-t-2xl bg-panel px-5 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
        <p className="pt-3 font-medium">Genres of {name}</p>
        <p className="mt-0.5 text-sm text-muted">Your changes stay, whatever later lookups find.</p>
        <ul className="mt-3 flex flex-wrap gap-2">
          {tags.map((t) => (
            <li key={t.tag} className="inline-flex items-center gap-1 rounded-full bg-raised py-1 pl-3 pr-1 text-sm">
              <span>{tagLabel(t.tag)}</span>
              <span className="text-xs text-muted">{t.kind}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Remove ${tagLabel(t.tag)}`}
                onClick={() => void change(t.tag, false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted active:bg-line"
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
          {tags.length === 0 && <li className="text-sm text-muted">Nothing known yet.</li>}
        </ul>
        <form onSubmit={(e) => void add(e)} className="mt-4 flex gap-2">
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Add: Persian rap, dark, 90s…"
            aria-label="Add a genre, mood or scene"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-base"
          />
          <button type="submit" disabled={busy || !text.trim()} className="min-h-11 rounded-full bg-brass px-4 text-sm font-semibold text-brass-ink disabled:opacity-50">
            Add
          </button>
        </form>
      </div>
    </div>
  );
}
