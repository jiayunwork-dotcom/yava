import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFFmpegWorkerErrorHandler,
  installFFmpegWorkerReporting,
  isFFmpegWorkerScriptUrl,
  parseWorkerErrorLocation,
  reportFFmpegWorkerError,
  workerErrorToException,
  type WorkerConstructorLike,
  type WorkerReportingScope,
} from "./ffmpeg-worker-reporting";

const WORKER_URL = "http://localhost/assets/worker-BzJKLsK6.js";
const ENTRY_URL = "http://localhost/assets/index-Dxaae_mS.js";

class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly url: string;
  readonly options?: WorkerOptions;
  readonly listeners = new Map<string, Set<EventListener>>();
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(url: string | URL, options?: WorkerOptions) {
    this.url = String(url);
    this.options = options;
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(): void {}
  postMessage(): void {}
  terminate(): void {}

  dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener.call(this, event);
    }
  }

  errorListenerCount(): number {
    return this.listeners.get("error")?.size ?? 0;
  }
}

function makeErrorEvent(
  init: {
    message?: string;
    filename?: string;
    lineno?: number;
    colno?: number;
    error?: unknown;
  } = {},
): ErrorEvent {
  return new ErrorEvent("error", {
    message: init.message ?? "Uncaught TypeError: boom",
    filename: init.filename ?? WORKER_URL,
    lineno: init.lineno ?? 1,
    colno: init.colno ?? 1234,
    error: init.error,
  });
}

describe("isFFmpegWorkerScriptUrl", () => {
  it("matches the hashed production worker chunk", () => {
    expect(isFFmpegWorkerScriptUrl(WORKER_URL)).toBe(true);
    expect(
      isFFmpegWorkerScriptUrl(
        "/assets/worker-abc123_-Z.js",
        "https://yava.video/",
      ),
    ).toBe(true);
  });

  it("matches the unbundled package worker in dev/pnpm paths", () => {
    expect(
      isFFmpegWorkerScriptUrl(
        "http://localhost:3000/node_modules/.pnpm/@ffmpeg+ffmpeg@0.12.15/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js",
      ),
    ).toBe(true);
    expect(
      isFFmpegWorkerScriptUrl(
        "/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js",
        "http://localhost:3000/",
      ),
    ).toBe(true);
  });

  it("rejects the page entry, other assets, and blob/core workers", () => {
    expect(isFFmpegWorkerScriptUrl(ENTRY_URL)).toBe(false);
    expect(isFFmpegWorkerScriptUrl("http://localhost/assets/index.css")).toBe(
      false,
    );
    expect(isFFmpegWorkerScriptUrl("blob:http://localhost/550e8400-e29b")).toBe(
      false,
    );
    expect(
      isFFmpegWorkerScriptUrl(
        "https://unpkg.com/@ffmpeg/core-mt@0.12.10/dist/esm/ffmpeg-core.worker.js",
      ),
    ).toBe(false);
    expect(isFFmpegWorkerScriptUrl("not a url at all")).toBe(false);
    expect(isFFmpegWorkerScriptUrl(undefined)).toBe(false);
    expect(isFFmpegWorkerScriptUrl(null)).toBe(false);
  });
});

describe("parseWorkerErrorLocation", () => {
  it("extracts URL and exact coordinates for the FFmpeg worker", () => {
    const location = parseWorkerErrorLocation(
      makeErrorEvent({ lineno: 4, colno: 1075 }),
    );
    expect(location).toEqual({
      url: WORKER_URL,
      line: 4,
      col: 1075,
      message: "Uncaught TypeError: boom",
    });
  });

  it("returns null for page-script errors and unrelated workers", () => {
    expect(
      parseWorkerErrorLocation(makeErrorEvent({ filename: ENTRY_URL })),
    ).toBeNull();
    expect(
      parseWorkerErrorLocation(
        makeErrorEvent({ filename: "blob:http://localhost/x" }),
      ),
    ).toBeNull();
  });
});

describe("workerErrorToException", () => {
  it("synthesizes a stack frame at the event coordinates", () => {
    const event = makeErrorEvent({
      message: "worker fault",
      lineno: 3,
      colno: 99,
    });
    const location = parseWorkerErrorLocation(event)!;
    const error = workerErrorToException(event, location);
    expect(error.name).toBe("FFmpegWorkerError");
    expect(error.message).toBe("worker fault");
    expect(error.stack).toContain(`${WORKER_URL}:3:99`);
  });

  it("keeps a worker-thrown Error whose stack already names the worker URL", () => {
    const original = new Error("deep worker failure");
    Object.defineProperty(original, "stack", {
      value: `Error: deep worker failure\n    at ${WORKER_URL}:1:42`,
    });
    const event = makeErrorEvent({ error: original });
    const location = parseWorkerErrorLocation(event)!;
    expect(workerErrorToException(event, location)).toBe(original);
  });
});

describe("FFmpeg worker Sentry bridge", () => {
  let disposers: Array<() => void> = [];

  afterEach(() => {
    for (const dispose of disposers.reverse()) dispose();
    disposers = [];
    FakeWorker.instances.length = 0;
    vi.restoreAllMocks();
  });

  function installWithSpies() {
    const captureException = vi.fn();
    const scope: WorkerReportingScope = {
      setTag: vi.fn(),
      setContext: vi.fn(),
    };
    const withScope = vi.fn((callback: (s: WorkerReportingScope) => void) =>
      callback(scope),
    );
    const dispose = installFFmpegWorkerReporting({
      WorkerImpl: FakeWorker as unknown as WorkerConstructorLike,
      captureException,
      withScope,
    });
    disposers.push(dispose);
    return { captureException, withScope, scope };
  }

  it("attaches exactly one error listener to the FFmpeg worker only", () => {
    installWithSpies();
    const Patched = globalThis.Worker as unknown as typeof FakeWorker;

    const worker = new Patched(WORKER_URL, { type: "module" });
    const entry = new Patched(ENTRY_URL, { type: "module" });
    const blobWorker = new Patched("blob:http://localhost/abc", {
      type: "module",
    });

    expect(worker).toBeInstanceOf(FakeWorker);
    expect(worker.errorListenerCount()).toBe(1);
    expect(entry.errorListenerCount()).toBe(0);
    expect(blobWorker.errorListenerCount()).toBe(0);
  });

  it("reports a pre-first-message worker error exactly once with URL and coordinates", () => {
    const { captureException, scope } = installWithSpies();
    const Patched = globalThis.Worker as unknown as typeof FakeWorker;
    const worker = new Patched(WORKER_URL, { type: "module" });
    const event = makeErrorEvent({ lineno: 1, colno: 2629 });

    worker.dispatch("error", event);
    // A duplicate dispatch of the same event object must not double-report.
    worker.dispatch("error", event);

    expect(captureException).toHaveBeenCalledTimes(1);
    const reported = captureException.mock.calls[0][0] as Error;
    expect(reported).toBeInstanceOf(Error);
    expect(reported.stack).toContain(`${WORKER_URL}:1:2629`);

    expect(scope.setTag).toHaveBeenCalledWith("yava.ffmpeg_worker_error", "1");
    expect(scope.setContext).toHaveBeenCalledWith(
      "ffmpeg_worker",
      expect.objectContaining({ url: WORKER_URL, line: 1, col: 2629 }),
    );
  });

  it("does not report page errors dispatched on the window", () => {
    const { captureException } = installWithSpies();
    const pageError = new ErrorEvent("error", {
      message: "same line number coincidence",
      filename: ENTRY_URL,
      lineno: 1,
      colno: 2629,
    });
    window.dispatchEvent(pageError);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a worker error and a page error at identical coordinates as two events", () => {
    const { captureException } = installWithSpies();
    const Patched = globalThis.Worker as unknown as typeof FakeWorker;

    // Worker exception at shared line/column numbers.
    const worker = new Patched(WORKER_URL, { type: "module" });
    worker.dispatch(
      "error",
      makeErrorEvent({ message: "worker side", lineno: 1, colno: 100 }),
    );

    // The page's own global handler (Sentry's window instrumentation in the
    // real app) captures the entry error; the bridge must not claim it.
    const pageEvent = new ErrorEvent("error", {
      message: "page side",
      filename: ENTRY_URL,
      lineno: 1,
      colno: 100,
    });
    expect(parseWorkerErrorLocation(pageEvent)).toBeNull();

    expect(captureException).toHaveBeenCalledTimes(1);
    const workerError = captureException.mock.calls[0][0] as Error;
    expect(workerError.stack).toContain(`${WORKER_URL}:1:100`);
    expect(workerError.stack).not.toContain(ENTRY_URL);
  });

  it("the handler wrapper dedupes the same event object", () => {
    const report = vi.fn();
    const handler = createFFmpegWorkerErrorHandler(report);
    const event = makeErrorEvent();
    handler(event);
    handler(event);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("reportFFmpegWorkerError returns false for non-worker events without calling capture", () => {
    const captureException = vi.fn();
    const reported = reportFFmpegWorkerError(
      makeErrorEvent({ filename: ENTRY_URL }),
      {
        captureException,
        withScope: (cb) => cb({ setTag: vi.fn(), setContext: vi.fn() }),
      },
    );
    expect(reported).toBe(false);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("restores the previous Worker constructor on dispose", () => {
    const original = globalThis.Worker;
    const dispose = installFFmpegWorkerReporting({
      WorkerImpl: FakeWorker as unknown as WorkerConstructorLike,
    });
    expect(globalThis.Worker).not.toBe(original);
    dispose();
    expect(globalThis.Worker).toBe(original);
  });
});
