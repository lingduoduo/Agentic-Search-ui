import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import * as api from "../../../../services/api";
import { CreateView } from "../CreateView";

const dataset = {
  name: "demo",
  path: null,
  docs: 0,
  domain: null,
  source: "Demo",
  available: true,
  served: false,
  managed: true,
  description: null,
  updated_at: null,
  character_count: null,
  hit_count: null,
};

function renderView() {
  return render(
    <MemoryRouter initialEntries={["/space/datasets/demo/documents/create"]}>
      <Routes>
        <Route path="/space/datasets/:name/documents/create" element={<CreateView />} />
        <Route path="/space/datasets/:name/documents" element={<p>Document list</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const completed = {
  filename: "notes.txt",
  status: "completed" as const,
  document_count: 1,
  error: null,
  size: 11,
  segment_count: 1,
  completed_segment_count: 1,
  processing_started_at: "2026-12-05T10:00:00.000Z",
  parsing_completed_at: "2026-12-05T10:00:00.100Z",
  splitting_completed_at: "2026-12-05T10:00:00.200Z",
  indexing_completed_at: "2026-12-05T10:00:01.500Z",
  completed_at: "2026-12-05T10:00:01.500Z",
};

afterEach(() => vi.restoreAllMocks());

it("reviews selected files before uploading and returns to the document list", async () => {
  vi.spyOn(api, "getDataset").mockResolvedValue(dataset);
  const files = [new File(["hello world"], "notes.txt")];
  const batch = { batch: "b1", done: true, files: [completed] };
  const create = vi.spyOn(api, "createDocuments").mockResolvedValue(batch);
  vi.spyOn(api, "getDocumentsStatus").mockResolvedValue(batch);
  renderView();
  await userEvent.click(await screen.findByRole("button", { name: "Next" }));
  expect(screen.getByText("Choose at least one file.")).toBeInTheDocument();
  await userEvent.upload(screen.getByLabelText("Files"), files);
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText(/notes\.txt ·/)).toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Previous" }));
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  await userEvent.click(screen.getByRole("button", { name: "Upload" }));
  expect(await screen.findByText("Done: 1 document added.")).toBeInTheDocument();
  expect(screen.getByText("11 B · took 1.5 s")).toBeInTheDocument();
  // Automatic processing (the default) sends no rule.
  expect(create).toHaveBeenCalledWith(
    "demo",
    files,
    undefined,
    expect.objectContaining({ onProgress: expect.any(Function) }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Back to documents" }));
  expect(await screen.findByText("Document list")).toBeInTheDocument();
});

it("uploads with custom processing once its settings are valid", async () => {
  vi.spyOn(api, "getDataset").mockResolvedValue(dataset);
  const files = [new File(["hello world"], "notes.txt")];
  const batch = { batch: "b1", done: true, files: [completed] };
  const create = vi.spyOn(api, "createDocuments").mockResolvedValue(batch);
  vi.spyOn(api, "getDocumentsStatus").mockResolvedValue(batch);
  renderView();
  await userEvent.upload(await screen.findByLabelText("Files"), files);
  await userEvent.click(screen.getByRole("button", { name: "Next" }));

  expect(screen.getByRole("radio", { name: /Automatic/ })).toBeChecked();
  expect(screen.queryByLabelText("Passage size (words)")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("radio", { name: /Custom/ }));
  const size = screen.getByLabelText("Passage size (words)");
  await userEvent.clear(size);
  await userEvent.type(size, "40");
  await userEvent.click(screen.getByRole("button", { name: "Upload" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Passage size must be a whole number from 50 to 2000 words.",
  );
  await userEvent.clear(size);
  await userEvent.type(size, "200");
  const overlap = screen.getByLabelText("Overlap (words)");
  await userEvent.clear(overlap);
  await userEvent.type(overlap, "100");
  await userEvent.click(screen.getByRole("button", { name: "Upload" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Overlap must be under half the passage size.",
  );
  await userEvent.clear(overlap);
  await userEvent.type(overlap, "20");
  const separators = screen.getByLabelText("Separators");
  await userEvent.clear(separators);
  await userEvent.type(separators, "\\n\\n{Enter}。");
  await userEvent.click(screen.getByRole("checkbox", { name: "Remove URLs and email addresses" }));
  expect(create).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Upload" }));

  expect(await screen.findByText("Done: 1 document added.")).toBeInTheDocument();
  expect(create).toHaveBeenCalledWith(
    "demo",
    files,
    {
      pre_process_rule: [
        { id: "remove_extra_space", enabled: false },
        { id: "remove_url_and_email", enabled: true },
      ],
      segment: { separators: ["\n\n", "。"], chunk_size: 200, chunk_overlap: 20 },
    },
    expect.objectContaining({ onProgress: expect.any(Function) }),
  );
});

it("prevents uploading into an unmanaged corpus", async () => {
  vi.spyOn(api, "getDataset").mockResolvedValue({ ...dataset, managed: false });
  renderView();
  expect(await screen.findByText("Import this dataset before adding files.")).toBeInTheDocument();
  expect(screen.queryByLabelText("Files")).not.toBeInTheDocument();
});
