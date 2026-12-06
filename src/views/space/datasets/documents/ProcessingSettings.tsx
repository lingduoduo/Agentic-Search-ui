import { useId } from "react";
import type { ProcessRule } from "../../../../models";

/** The processing step's form state; numbers stay text while they are typed. */
export interface ProcessingChoice {
  mode: "automatic" | "custom";
  chunkSize: string;
  chunkOverlap: string;
  /** One separator a line; `\n` stands for a line break and `\t` for a tab. */
  separators: string;
  removeExtraSpace: boolean;
  removeUrlAndEmail: boolean;
}

/** Automatic, with custom fields starting from what automatic does. */
export const DEFAULT_PROCESSING: ProcessingChoice = {
  mode: "automatic",
  chunkSize: "300",
  chunkOverlap: "30",
  separators: "\\n\\n\n\\n",
  removeExtraSpace: false,
  removeUrlAndEmail: false,
};

// Mirror the backend's limits, so a bad rule is caught before uploading.
const MIN_SIZE = 50;
const MAX_SIZE = 2000;
const MAX_SEPARATORS = 20;
const MAX_SEPARATOR_LENGTH = 20;

const separatorsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/\\n/g, "\n").replace(/\\t/g, "\t"));

/** What is wrong with the settings, or "" when they can be sent. */
export function checkProcessing(choice: ProcessingChoice): string {
  if (choice.mode === "automatic") return "";
  const size = Number(choice.chunkSize);
  if (!Number.isInteger(size) || size < MIN_SIZE || size > MAX_SIZE) {
    return `Passage size must be a whole number from ${MIN_SIZE} to ${MAX_SIZE} words.`;
  }
  const overlap = Number(choice.chunkOverlap);
  if (choice.chunkOverlap.trim() === "" || !Number.isInteger(overlap) || overlap < 0) {
    return "Overlap must be a whole number of words.";
  }
  if (overlap * 2 >= size) return "Overlap must be under half the passage size.";
  const separators = separatorsOf(choice.separators);
  if (!separators.length) return "Add at least one separator.";
  if (separators.length > MAX_SEPARATORS) return `Use at most ${MAX_SEPARATORS} separators.`;
  if (separators.some((sep) => sep.length > MAX_SEPARATOR_LENGTH)) {
    return `Each separator can be at most ${MAX_SEPARATOR_LENGTH} characters.`;
  }
  return "";
}

/** The rule to upload with; automatic processing sends none. Check it first. */
export function toRule(choice: ProcessingChoice): ProcessRule | undefined {
  if (choice.mode === "automatic") return undefined;
  return {
    pre_process_rule: [
      { id: "remove_extra_space", enabled: choice.removeExtraSpace },
      { id: "remove_url_and_email", enabled: choice.removeUrlAndEmail },
    ],
    segment: {
      separators: separatorsOf(choice.separators),
      chunk_size: Number(choice.chunkSize),
      chunk_overlap: Number(choice.chunkOverlap),
    },
  };
}

/** Automatic or custom splitting of the text and Markdown files being uploaded. */
export function ProcessingSettings({
  value,
  onChange,
  disabled = false,
}: {
  value: ProcessingChoice;
  onChange: (value: ProcessingChoice) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const set = (patch: Partial<ProcessingChoice>) => onChange({ ...value, ...patch });

  return (
    <fieldset className="datasets-processing" disabled={disabled}>
      <legend>Processing</legend>
      <label className="datasets-processing__mode">
        <input
          type="radio"
          name={`${id}-mode`}
          checked={value.mode === "automatic"}
          onChange={() => set({ mode: "automatic" })}
        />
        <span>
          <strong>Automatic</strong>
          <small>Text and Markdown are split into passages of about 300 words.</small>
        </span>
      </label>
      <label className="datasets-processing__mode">
        <input
          type="radio"
          name={`${id}-mode`}
          checked={value.mode === "custom"}
          onChange={() => set({ mode: "custom" })}
        />
        <span>
          <strong>Custom</strong>
          <small>Choose the passage size, where to split and what to clean up first.</small>
        </span>
      </label>
      <p className="tool-field-desc">JSONL files keep one document per line either way.</p>

      {value.mode === "custom" && (
        <div className="datasets-processing__custom">
          <div className="tool-field">
            <label htmlFor={`${id}-size`}>Passage size (words)</label>
            <input
              id={`${id}-size`}
              type="number"
              min={MIN_SIZE}
              max={MAX_SIZE}
              step={1}
              value={value.chunkSize}
              onChange={(event) => set({ chunkSize: event.target.value })}
            />
          </div>
          <div className="tool-field">
            <label htmlFor={`${id}-overlap`}>Overlap (words)</label>
            <input
              id={`${id}-overlap`}
              type="number"
              min={0}
              step={1}
              value={value.chunkOverlap}
              onChange={(event) => set({ chunkOverlap: event.target.value })}
            />
            <span className="tool-field-desc">
              Words repeated between neighbouring passages; under half the passage size.
            </span>
          </div>
          <div className="tool-field">
            <label htmlFor={`${id}-separators`}>Separators</label>
            <textarea
              id={`${id}-separators`}
              rows={3}
              spellCheck={false}
              value={value.separators}
              onChange={(event) => set({ separators: event.target.value })}
            />
            <span className="tool-field-desc">
              One a line, coarsest first; write \n for a line break and \t for a tab. Text no
              separator breaks is cut between words.
            </span>
          </div>
          <label className="datasets-processing__check">
            <input
              type="checkbox"
              checked={value.removeExtraSpace}
              onChange={(event) => set({ removeExtraSpace: event.target.checked })}
            />
            Collapse extra spaces and blank lines
          </label>
          <label className="datasets-processing__check">
            <input
              type="checkbox"
              checked={value.removeUrlAndEmail}
              onChange={(event) => set({ removeUrlAndEmail: event.target.checked })}
            />
            Remove URLs and email addresses
          </label>
        </div>
      )}
    </fieldset>
  );
}
