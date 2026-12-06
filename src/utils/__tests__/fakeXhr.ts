import { vi } from "vitest";

/** An XMLHttpRequest stand-in the test drives by hand; `stubXhr` installs it. */
export class FakeXhr {
  static last: FakeXhr | undefined;
  method = "";
  url = "";
  body: unknown;
  withCredentials = false;
  status = 0;
  responseText = "";
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  abort = vi.fn(() => this.onabort?.());

  constructor() {
    FakeXhr.last = this;
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  send(body: unknown) {
    this.body = body;
  }

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }

  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
  }
}

/** Replaces XMLHttpRequest until `vi.unstubAllGlobals()`. */
export function stubXhr() {
  FakeXhr.last = undefined;
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
}

/** The request the code under test just sent. */
export function lastXhr(): FakeXhr {
  if (!FakeXhr.last) throw new Error("No XMLHttpRequest was sent.");
  return FakeXhr.last;
}
