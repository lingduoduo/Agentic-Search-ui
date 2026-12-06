import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createDocuments } from "../../../../services/api";
import type { DocumentBatchView, UploadFileView } from "../../../../models";
import { useDocumentBatch } from "../../../../hooks/useDataset";
import {
  DEFAULT_PROCESSING,
  ProcessingSettings,
  checkProcessing,
  toRule,
} from "./ProcessingSettings";

// Mirrors the backend's limits, so a bad pick is caught before uploading.
const EXTENSIONS = [".jsonl", ".txt", ".md"];
export const MAX_FILES = 20;
export const MAX_BYTES = 10 * 1024 * 1024;

const STATUS_LABELS = {
  waiting: "Waiting",
  parsing: "Reading",
  splitting: "Splitting",
  indexing: "Indexing",
  completed: "Added",
  error: "Failed",
} as const;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How long a finished file took, from its stage times. */
function duration(file: UploadFileView): string {
  if (!file.processing_started_at || !file.completed_at) return "";
  const ms = Date.parse(file.completed_at) - Date.parse(file.processing_started_at);
  return Number.isFinite(ms) ? `took ${(Math.max(ms, 0) / 1000).toFixed(1)} s` : "";
}

const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** What is wrong with a selection, or "" when it can be uploaded. */
export function checkFiles(files: File[]): string {
  if (!files.length) return "Choose at least one file.";
  if (files.length > MAX_FILES) return `Upload at most ${MAX_FILES} files at a time.`;
  for (const file of files) {
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
    if (!EXTENSIONS.includes(ext)) return `${file.name}: use .jsonl, .txt or .md files.`;
    if (file.size > MAX_BYTES) return `${file.name} is over the 10 MB limit.`;
  }
  return "";
}

/** Upload files to a managed dataset and follow each file until it is processed. */
export function UploadForm({
  datasetName,
  onClose,
  onUploaded,
  review = false,
}: {
  review?: boolean;
  datasetName: string;
  onClose: () => void;
  /** Once every file is processed, so the table reloads. */
  onUploaded: () => void;
}) {
  const fileId = useId();
  const [reviewing, setReviewing] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [processing, setProcessing] = useState(DEFAULT_PROCESSING);
  const [uploading, setUploading] = useState(false);
  /** The share of the files sent, 0–1. */
  const [sent, setSent] = useState(0);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState<DocumentBatchView | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const problem = checkFiles(files);
    if (problem) {
      setError(problem);
      return;
    }
    if (review && !reviewing) {
      setError("");
      setReviewing(true);
      return;
    }
    const invalid = checkProcessing(processing);
    if (invalid) {
      setError(invalid);
      return;
    }
    setUploading(true);
    setSent(0);
    setError("");
    try {
      setAccepted(
        await createDocuments(datasetName, files, toRule(processing), { onProgress: setSent }),
      );
    } catch (cause) {
      setError(messageOf(cause, "Unable to upload the files."));
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      {review && (
        <ol className="datasets-upload__steps" aria-label="Upload steps">
          {["Upload", "Processing settings", "Data processing"].map((label, index) => (
            <li
              key={label}
              aria-current={(accepted ? 2 : reviewing ? 1 : 0) === index ? "step" : undefined}
            >
              {label}
            </li>
          ))}
        </ol>
      )}
      {accepted ? (
        <BatchProgress datasetName={datasetName} accepted={accepted} onDone={onUploaded}>
          <div className="form-actions">
            <button type="button" className="btn-ghost" onClick={onClose}>
              {review ? "Back to documents" : "Close"}
            </button>
          </div>
        </BatchProgress>
      ) : (
        // Our checks name the limits; the browser's own would block them.
        <form noValidate onSubmit={handleSubmit}>
          <div
            className="tool-field"
            hidden={reviewing}
            style={reviewing ? { display: "none" } : undefined}
          >
            <label htmlFor={fileId}>Files</label>
            <input
              id={fileId}
              type="file"
              disabled={uploading}
              multiple
              accept={EXTENSIONS.join(",")}
              onChange={(event) => {
                setFiles(Array.from(event.target.files ?? []));
                setError("");
              }}
            />
            <span className="tool-field-desc">
              .jsonl: one document per line with contents (or text), and optional id, title and
              metadata. .txt and .md: split into passages of about 300 words
              {review ? ", or as you choose in the next step" : ""}. Up to {MAX_FILES} files, 10 MB
              each.
            </span>
          </div>
          {reviewing && (
            <>
              <ProcessingSettings
                value={processing}
                disabled={uploading}
                onChange={(value) => {
                  setProcessing(value);
                  setError("");
                }}
              />
              <div className="tool-field">
                <h3>Files</h3>
                <ul>
                  {files.map((file, index) => (
                    <li key={`${file.name}-${index}`}>
                      {file.name} · {formatSize(file.size)}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="form-actions">
            {reviewing && (
              <button
                type="button"
                className="btn-ghost"
                disabled={uploading}
                onClick={() => {
                  setReviewing(false);
                  setError("");
                }}
              >
                Previous
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={uploading}>
              {uploading
                ? `Uploading… ${Math.round(sent * 100)}%`
                : review && !reviewing
                  ? "Next"
                  : "Upload"}
            </button>
            <button type="button" className="btn-ghost" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </>
  );
}

function BatchProgress({
  datasetName,
  accepted,
  onDone,
  children,
}: {
  datasetName: string;
  accepted: DocumentBatchView;
  onDone: () => void;
  children: ReactNode;
}) {
  const { batch, error } = useDocumentBatch(datasetName, accepted);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    if (batch.done) doneRef.current();
  }, [batch.done]);
  const added = batch.files.reduce((sum, file) => sum + file.document_count, 0);

  return (
    <div>
      <ul className="datasets-upload__files" aria-label="Upload progress">
        {batch.files.map((file, index) => (
          <li key={`${file.filename}-${index}`} data-status={file.status}>
            <span>{file.filename}</span>
            <span>
              {STATUS_LABELS[file.status] ?? file.status}
              {file.status === "completed" &&
                ` · ${file.document_count} document${file.document_count === 1 ? "" : "s"}`}
              {file.status === "indexing" &&
                ` · ${file.completed_segment_count} / ${file.segment_count} passages`}
            </span>
            <small>{[formatSize(file.size), duration(file)].filter(Boolean).join(" · ")}</small>
            {file.status === "indexing" && (
              <progress
                aria-label={`${file.filename}: passages stored`}
                max={Math.max(file.segment_count, 1)}
                value={file.completed_segment_count}
              />
            )}
            {file.error && <small>{file.error}</small>}
          </li>
        ))}
      </ul>
      <p role="status" className="datasets-detail__note">
        {batch.done
          ? `Done: ${added} document${added === 1 ? "" : "s"} added.`
          : "Processing the files…"}
      </p>
      {error && <p className="form-error">{error}</p>}
      {children}
    </div>
  );
}
