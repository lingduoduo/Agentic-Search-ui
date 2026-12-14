import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { getDocument, updateDocument } from "../../../../../services/api";
import { Dialog } from "../../Dialog";
import { messageOf } from "../../../../../utils/request";

export function UpdateDocumentNameModal({
  datasetName,
  documentId,
  onClose,
  onChanged,
}: {
  datasetName: string;
  documentId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    getDocument(datasetName, documentId, { signal: controller.signal })
      .then((document) => {
        if (controller.signal.aborted) return;
        setName(document.title ?? "");
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(messageOf(cause, "Unable to load the document."));
        }
      });
    return () => controller.abort();
  }, [datasetName, documentId]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!loaded || saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("The document name cannot be empty.");
      return;
    }
    if (trimmed.length > 100) {
      setError("The document name cannot exceed 100 characters.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await updateDocument(datasetName, documentId, { title: trimmed });
    } catch (cause) {
      setError(messageOf(cause, "Unable to rename the document."));
      setSaving(false);
      return;
    }
    onChanged();
    onClose();
  }

  return (
    <Dialog title="Rename Document" onClose={saving ? () => {} : onClose}>
      {!loaded && !error && <p role="status">Loading…</p>}
      <form onSubmit={handleSubmit}>
        <div className="tool-field">
          <label htmlFor="document-name">Document Name</label>
          <input
            id="document-name"
            type="text"
            value={name}
            maxLength={100}
            placeholder="Enter the document name"
            disabled={!loaded || saving}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "document-name-error" : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          <small>{name.length}/100</small>
        </div>
        {error && (
          <p id="document-name-error" className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!loaded || saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
