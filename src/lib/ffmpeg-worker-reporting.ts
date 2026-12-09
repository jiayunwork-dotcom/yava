import * as Sentry from "@sentry/react";

/**
 * Bridges uncaught errors thrown inside the FFmpeg API worker to Sentry.
 *
 * `@ffmpeg/ffmpeg` creates its module worker from the emitted
 * `assets/worker-[hash].js` chunk and keeps the Worker instance in a private
 * field; it never assigns `worker.onerror`. An exception that escapes the
 * worker before it posts its first message therefore fires an `error` event on
 * the Worker object in the main thread and never reaches `window.onerror`, so
 * the browser SDK's global handlers cannot see it.
 *
 * We wrap the global `Worker` constructor once and attach a single error
 * listener to the one worker whose URL is the FFmpeg worker emitted by this
 * build. The ErrorEvent keeps the worker's own URL and line/column, which is what
 * lets the release's uploaded worker source map symbolicate the frame without
 * confusing it with the page entry's map (the two maps have independent
 * `sources`).
 */

/**
 * Matches the FFmpeg API worker produced by Vite from
 * `@ffmpeg/ffmpeg/dist/esm/worker.js`:
 * - production: `/assets/worker-<hash>.js` (served from `pnpm preview`/Vercel)
 * - local dev / tests: the unbundled package file under `node_modules`
 *
 * The FFmpeg *core* pthread worker (`ffmpeg-core.worker.js`, fetched from the
 * CDN and turned into a blob URL in the multithreaded build) intentionally does
 * not match: it is not a file in this release's `dist`.
 */
const FFMPEG_WORKER_PATH_RE =
  /(?:^|\/)assets\/worker-[A-Za-z0-9_-]+\.js(?:[?#].*)?$|(?:^|\/)node_modules\/(?:\.pnpm\/@ffmpeg\+ffmpeg@[^/]+\/node_modules\/)?@ffmpeg\/ffmpeg\/dist\/esm\/worker\.js(?:[?#].*)?$/;

/** Structural slice of a worker `ErrorEvent` this module consumes. */
export interface WorkerErrorEventLike {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
}

export interface WorkerErrorLocation {
  url: string;
  line: number;
  col: number;
  message: string;
}

export type CaptureException = (error: unknown) => void;

export type RunWithScope = (
  callback: (scope: WorkerReportingScope) => void,
) => void;

export interface WorkerReportingDeps {
  /** Worker constructor to patch; defaults to the global `Worker`. */
  WorkerImpl?: WorkerConstructorLike;
  /** Sentry capture seam, defaulting to the real SDK. */
  captureException?: CaptureException;
  /** Scope seam, defaulting to `Sentry.withScope`. */
  withScope?: RunWithScope;
}

export interface WorkerReportingScope {
  setTag: (key: string, value: string) => void;
  setContext: (key: string, context: Record<string, unknown>) => void;
}

export interface WorkerConstructorLike {
  new (scriptURL: string | URL, options?: WorkerOptions): Worker;
  prototype: Worker;
}

/** Whether a constructed worker script URL is this release's FFmpeg worker. */
export function isFFmpegWorkerScriptUrl(
  url: string | URL | null | undefined,
  base: string = globalThis.location?.href ?? "http://localhost/",
): boolean {
  if (url === null || url === undefined || url === "") return false;
  let pathname: string;
  try {
    const resolved = typeof url === "string" ? new URL(url, base) : url;
    // blob:/data: workers (the emscripten pthread workers) are not the
    // release chunk we uploaded a map for.
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return false;
    }
    pathname = resolved.pathname;
  } catch {
    return false;
  }
  return FFMPEG_WORKER_PATH_RE.test(pathname);
}

/**
 * Extract the worker URL and exact coordinates from an error event. Returns
 * `null` for events that do not name the FFmpeg worker, so unrelated workers
 * and page errors are never claimed by this bridge.
 */
export function parseWorkerErrorLocation(
  event: WorkerErrorEventLike,
): WorkerErrorLocation | null {
  const filename = event.filename ?? "";
  if (!isFFmpegWorkerScriptUrl(filename)) return null;
  const url = new URL(
    filename,
    globalThis.location?.href ?? "http://localhost/",
  ).href;
  return {
    url,
    line:
      typeof event.lineno === "number" && Number.isFinite(event.lineno)
        ? event.lineno
        : 0,
    col:
      typeof event.colno === "number" && Number.isFinite(event.colno)
        ? event.colno
        : 0,
    message: event.message || "Uncaught error in the FFmpeg worker",
  };
}

/**
 * Build the error Sentry should report.
 *
 * When the worker event carries the original thrown `Error` (with a stack whose
 * frames already use the worker URL and coordinates), keep it. Otherwise
 * synthesize an error whose stack is a single frame at the event's exact
 * line/column; Sentry's stack parser turns that frame into a `filename` plus
 * `lineno`/`colno` that the uploaded worker map resolves.
 */
export function workerErrorToException(
  event: WorkerErrorEventLike,
  location: WorkerErrorLocation,
): Error {
  const { url, line, col, message } = location;
  const thrown = event.error;
  if (
    thrown instanceof Error &&
    typeof thrown.stack === "string" &&
    thrown.stack.includes(url)
  ) {
    return thrown;
  }
  const error = new Error(message);
  error.name = "FFmpegWorkerError";
  Object.defineProperty(error, "stack", {
    configurable: true,
    writable: true,
    value: `${error.name}: ${message}\n    at ${url}:${line}:${col}`,
  });
  return error;
}

/**
 * Create the single error listener for one worker. A `WeakSet` on the event
 * object makes double dispatch (or a listener registered twice) report once.
 */
export function createFFmpegWorkerErrorHandler(
  report: (event: WorkerErrorEventLike) => void,
): (event: Event) => void {
  const handled = new WeakSet<object>();
  return (event: Event) => {
    if (handled.has(event)) return;
    handled.add(event);
    report(event as WorkerErrorEventLike);
  };
}

/** Default reporter: parse, build the exception, and capture it in a scope. */
export function reportFFmpegWorkerError(
  event: WorkerErrorEventLike,
  deps: Pick<WorkerReportingDeps, "captureException" | "withScope"> = {},
): boolean {
  const location = parseWorkerErrorLocation(event);
  if (!location) return false;

  const captureException: CaptureException =
    deps.captureException ?? ((error) => Sentry.captureException(error));
  const withScope: RunWithScope =
    deps.withScope ??
    ((callback) =>
      Sentry.withScope((scope) =>
        callback(scope as unknown as WorkerReportingScope),
      ));

  const error = workerErrorToException(event, location);
  withScope((scope) => {
    scope.setTag("yava.ffmpeg_worker_error", "1");
    scope.setContext("ffmpeg_worker", {
      url: location.url,
      line: location.line,
      col: location.col,
      message: location.message,
    });
    captureException(error);
  });
  return true;
}

const PATCHED_FLAG = "__yavaFFmpegWorkerReportingPatched__";

/**
 * Patch the global `Worker` constructor so every FFmpeg API worker gets the
 * error bridge. Idempotent within a realm; returns a dispose function that
 * restores the original constructor (used by tests and HMR).
 */
export function installFFmpegWorkerReporting(
  deps: WorkerReportingDeps = {},
): () => void {
  const Target =
    deps.WorkerImpl ??
    (globalThis as { Worker?: WorkerConstructorLike }).Worker;
  if (!Target) return () => {};

  const globalScope = globalThis as unknown as Record<string, unknown>;
  if ((Target as unknown as Record<string, unknown>)[PATCHED_FLAG]) {
    return () => {};
  }

  const handle = createFFmpegWorkerErrorHandler((event) =>
    reportFFmpegWorkerError(event, deps),
  );

  class PatchedWorker extends Target {
    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      super(scriptURL, options);
      if (isFFmpegWorkerScriptUrl(scriptURL)) {
        this.addEventListener("error", handle);
      }
    }
  }

  Object.defineProperty(PatchedWorker, PATCHED_FLAG, {
    value: true,
    configurable: true,
  });
  // Preserve the original constructor's static identity where tooling checks it.
  try {
    Object.setPrototypeOf(PatchedWorker, Target);
  } catch {
    // Some environments freeze the prototype chain; the subclass still works.
  }

  const original = globalScope.Worker;
  globalScope.Worker = PatchedWorker;

  return () => {
    if (globalScope.Worker === PatchedWorker) {
      globalScope.Worker = original;
    }
  };
}
