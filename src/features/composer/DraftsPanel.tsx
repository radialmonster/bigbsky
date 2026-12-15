import { useCallback, useEffect, useState } from "react";
import { deleteDraft, listDrafts, saveDraft, type SavedDraft } from "../../auth";
import { formatPostTime } from "../../lib/time";

// Drafts shared with the official Bluesky app. Saving always creates a new
// draft: one made on a phone can point at photos only that phone has, and
// writing over it from here would lose them.
export function DraftsPanel({ text, onOpen }: { text: string; onOpen: (text: string) => void }) {
  const [drafts, setDrafts] = useState<SavedDraft[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (action?: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action?.();
      setDrafts(await listDrafts());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Drafts are unavailable right now.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <section className="drafts-panel" aria-label="Drafts">
      <header>
        <h3>Drafts</h3>
        <button type="button" disabled={busy || !text.trim()} onClick={() => void run(() => saveDraft(text))}>
          Save as draft
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {drafts?.length === 0 && <p>No saved drafts.</p>}
      <ul>
        {drafts?.map((draft) => (
          <li key={draft.id}>
            <p>{draft.text || "(no text)"}</p>
            <small>
              {formatPostTime(draft.updatedAt)}
              {draft.hasMedia && " · has media that only the official app can open"}
            </small>
            <button
              type="button"
              disabled={!draft.text}
              onClick={() => {
                if (!text.trim() || text === draft.text || window.confirm("Replace the text in the composer with this draft?")) {
                  onOpen(draft.text);
                }
              }}
            >
              Open
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Delete this draft? It is removed from the official app too.")) {
                  void run(() => deleteDraft(draft.id));
                }
              }}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
