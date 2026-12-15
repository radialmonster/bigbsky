import { useState } from "react";

export function PostEditor({
  initialText,
  onSave,
  onClose,
}: {
  initialText: string;
  onSave: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Bluesky's limit is 300 graphemes, not UTF-16 units.
  const length = [...new Intl.Segmenter().segment(text)].length;

  return (
    <form
      className="post-editor"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        onSave(text.trim()).then(onClose, (reason: unknown) => {
          setError(reason instanceof Error ? reason.message : "Could not save the edit.");
          setBusy(false);
        });
      }}
    >
      <textarea aria-label="Edit post text" value={text} rows={4} onChange={(event) => setText(event.target.value)} />
      <div>
        <button type="submit" disabled={busy || !text.trim() || length > 300 || text.trim() === initialText.trim()}>
          {busy ? "Saving…" : "Save edit"}
        </button>
        <button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <small>{300 - length}</small>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
