import { clearCredential } from "./auth";
import { apiPrefix, httpCode } from "../config";

// For a plain request; streams have no timeout, since an agent run can take longer.
const TIME_OUT = 100_000;

// Defaults for every request; per-request options override them. The session is
// an HttpOnly cookie, sent cross-origin only in direct mode.
const BASE_FETCH_OPTIONS: RequestInit = {
  credentials: apiPrefix ? "include" : "same-origin",
};

/** Cancellation options shared by domain service functions. */
export type RequestOptions = Pick<RequestInit, "signal">;

type FetchOptionType = Omit<RequestInit, "body"> & {
  params?: Record<string, string | number | boolean | null | undefined>;
  body?: BodyInit | object | null;
};

export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RequestError";
  }
}

// Appends params before any fragment, skipping empty values.
const buildUrl = (url: string, params: FetchOptionType["params"]) => {
  const search = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") search.append(key, String(value));
  });
  const query = search.toString();
  if (!query) return url;
  const [path, fragment] = url.split("#", 2);
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${query}${fragment === undefined ? "" : `#${fragment}`}`;
};

// Plain objects are sent as JSON; FormData, URLSearchParams, strings, etc. pass through untouched.
const encodeBody = (body: FetchOptionType["body"], headers: Headers) => {
  if (!body || typeof body !== "object") return body;
  const prototype = Object.getPrototypeOf(body);
  if (prototype !== Object.prototype && prototype !== null) return body as BodyInit;
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return JSON.stringify(body);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isEnvelope = (
  value: unknown,
): value is Record<string, unknown> & { code: string; message: string } =>
  isRecord(value) &&
  typeof value.code === "string" &&
  typeof value.message === "string" &&
  "data" in value;

// Support FastAPI detail strings/validation arrays and shared response envelopes.
const errorMessage = (payload: unknown, fallback: string): string => {
  if (!isRecord(payload)) return fallback;
  if (typeof payload.detail === "string" && payload.detail.trim()) return payload.detail;
  if (Array.isArray(payload.detail)) {
    const messages = payload.detail.filter(isRecord).flatMap((error) => {
      if (typeof error.msg !== "string" || !error.msg.trim()) return [];
      const path = Array.isArray(error.loc)
        ? error.loc
            .filter((part) => typeof part === "string" || typeof part === "number")
            .filter(
              (part, index) =>
                index !== 0 ||
                !["body", "query", "path", "header", "cookie"].includes(String(part)),
            )
            .join(".")
        : "";
      return [path ? `${path}: ${error.msg}` : error.msg];
    });
    if (messages.length) return messages.join("; ");
  }
  if (typeof payload.message === "string" && payload.message.trim()) return payload.message;
  return fallback;
};

const readHttpError = async (response: Response): Promise<RequestError> => {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    /* Non-JSON error pages use the HTTP status. */
  }
  const codes: Record<number, string> = {
    401: httpCode.unauthorized,
    403: httpCode.forbidden,
    404: httpCode.notFound,
    422: httpCode.validateError,
  };
  return new RequestError(
    errorMessage(payload, `Request failed with ${response.status}`),
    response.status,
    isRecord(payload) && typeof payload.code === "string" && payload.code
      ? payload.code
      : (codes[response.status] ?? httpCode.fail),
  );
};

/** Sends the request; resolves with an ok response or throws a RequestError. */
const send = async (url: string, { params, body, ...init }: FetchOptionType) => {
  const headers = new Headers(init.headers);
  init.signal?.throwIfAborted();
  const requestBody = encodeBody(body, headers);
  let response: Response;
  try {
    response = await globalThis.fetch(apiPrefix + buildUrl(url, params), {
      ...BASE_FETCH_OPTIONS,
      ...init,
      headers,
      body: requestBody,
    });
  } catch (cause) {
    init.signal?.throwIfAborted();
    if (cause instanceof TypeError) {
      throw new RequestError(
        "Unable to connect to the server. Check your connection and try again.",
        undefined,
        "NETWORK_ERROR",
        { cause },
      );
    }
    throw cause;
  }
  init.signal?.throwIfAborted();
  if (!response.ok) {
    const error = await readHttpError(response);
    init.signal?.throwIfAborted();
    // Any 401 means the session cookie no longer works.
    if (response.status === 401) clearCredential();
    throw error;
  }
  return response;
};

const readJson = async <T>(response: Response): Promise<T> => {
  if (response.status === 204) return undefined as T;
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new RequestError(
      "The server returned an invalid JSON response.",
      response.status,
      "INVALID_JSON",
      { cause },
    );
  }
  if (isEnvelope(payload) && payload.code !== httpCode.success) {
    throw new RequestError(
      errorMessage(payload, "The request failed."),
      response.status,
      payload.code,
    );
  }
  return payload as T;
};

export const request = async <T>(url: string, options: FetchOptionType = {}): Promise<T> => {
  const { signal } = options;
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(
      new RequestError("Request timed out. Please try again.", undefined, "TIMEOUT"),
    );
  }, TIME_OUT);

  try {
    const response = await send(url, { ...options, signal: controller.signal });
    // Also discard responses from transports that complete despite cancellation.
    controller.signal.throwIfAborted();
    const data = await readJson<T>(response);
    controller.signal.throwIfAborted();
    return data;
  } catch (cause) {
    // Report the abort reason (the caller's or the timeout) over a generic AbortError.
    controller.signal.throwIfAborted();
    throw cause;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
};

export const get = <T>(url: string, options: FetchOptionType = {}) =>
  request<T>(url, { ...options, method: "GET" });

export const post = <T>(url: string, options: FetchOptionType = {}) =>
  request<T>(url, { ...options, method: "POST" });

export const put = <T>(url: string, options: FetchOptionType = {}) =>
  request<T>(url, { ...options, method: "PUT" });

export const patch = <T>(url: string, options: FetchOptionType = {}) =>
  request<T>(url, { ...options, method: "PATCH" });

export const del = <T>(url: string, options: FetchOptionType = {}) =>
  request<T>(url, { ...options, method: "DELETE" });

export type UploadOptions = RequestOptions & {
  /** The share of the body sent so far, from 0 to 1. */
  onProgress?: (fraction: number) => void;
};

/**
 * POSTs form data like `post`, reporting how much has been sent. fetch cannot
 * report request-body progress, so this uses XMLHttpRequest. No timeout: a large
 * upload on a slow link can take longer than a plain request.
 */
export const upload = <T>(
  url: string,
  body: FormData,
  { signal, onProgress }: UploadOptions = {},
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const settle = (finish: () => Promise<T>) => {
      signal?.removeEventListener("abort", abort);
      finish().then(resolve, reject);
    };

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onabort = () => settle(() => Promise.reject(signal?.reason));
    xhr.onerror = () =>
      settle(() =>
        Promise.reject(
          new RequestError(
            "Unable to connect to the server. Check your connection and try again.",
            undefined,
            "NETWORK_ERROR",
          ),
        ),
      );
    // Read the answer the way fetch's is read, so errors and envelopes match.
    xhr.onload = () =>
      settle(async () => {
        const response = new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
        });
        if (!response.ok) {
          const error = await readHttpError(response);
          // Any 401 means the session cookie no longer works.
          if (response.status === 401) clearCredential();
          throw error;
        }
        return readJson<T>(response);
      });

    xhr.open("POST", apiPrefix + url);
    xhr.withCredentials = BASE_FETCH_OPTIONS.credentials === "include";
    xhr.send(body);
  });

// One SSE block: its `data:` lines joined, parsed as JSON. Comment-only blocks
// (the backend's `: keepalive`) have no data and yield nothing.
const parseEvent = <T>(block: string): T | undefined => {
  const data: string[] = [];
  block.split("\n").forEach((line) => {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  });
  if (!data.length) return undefined;
  try {
    return JSON.parse(data.join("\n")) as T;
  } catch {
    throw new RequestError("The server returned an invalid stream event.");
  }
};

/** POSTs and yields each server-sent event's JSON data as it arrives. */
export async function* stream<T>(url: string, options: FetchOptionType = {}): AsyncGenerator<T> {
  const response = await send(url, { ...options, method: "POST" });
  options.signal?.throwIfAborted();
  if (!response.headers.get("Content-Type")?.toLowerCase().includes("text/event-stream")) {
    await readJson(response);
    options.signal?.throwIfAborted();
    throw new RequestError(
      "The server did not return an event stream.",
      response.status,
      "INVALID_STREAM",
    );
  }
  if (!response.body) {
    throw new RequestError("The server returned an empty event stream.", response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  try {
    while (!finished) {
      const { value, done } = await reader.read();
      options.signal?.throwIfAborted();
      finished = done;
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const event = parseEvent<T>(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        options.signal?.throwIfAborted();
        if (event !== undefined) yield event;
      }
    }
  } catch (cause) {
    options.signal?.throwIfAborted();
    if (cause instanceof TypeError) {
      throw new RequestError(
        "The connection was interrupted. Please try again.",
        response.status,
        "NETWORK_ERROR",
        { cause },
      );
    }
    throw cause;
  } finally {
    // The caller stopped early: release the connection.
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** HTTP status attached to a request rejection, when there was one. */
export function errorStatus(err: unknown): number | undefined {
  return typeof err === "object" && err !== null && "status" in err
    ? (err as { status?: number }).status
    : undefined;
}

/** A caught error's message, or `fallback` when it is not an Error. */
export function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}
