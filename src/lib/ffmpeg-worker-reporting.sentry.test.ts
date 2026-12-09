import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/react";
import {
  reportFFmpegWorkerError,
  type WorkerErrorEventLike,
} from "./ffmpeg-worker-reporting";

const WORKER_URL = "https://127.0.0.1:4173/assets/worker-BzJKLsK6.js";
const ENTRY_URL = "https://127.0.0.1:4173/assets/index-CGmUgYsm.js";

interface SentryFrame {
  filename?: string;
  lineno?: number;
  colno?: number;
}
interface SentryEvent {
  release?: string;
  tags?: Record<string, string>;
  contexts?: Record<string, Record<string, unknown>>;
  exception?: {
    values?: Array<{ stacktrace?: { frames?: SentryFrame[] } }>;
  };
}

/** Extract the JSON event items from serialized Sentry envelopes. */
function parseEnvelope(body: string): SentryEvent[] {
  const lines = body.split("\n");
  const events: SentryEvent[] = [];
  for (let i = 1; i < lines.length; i++) {
    let header: { type?: string };
    try {
      header = JSON.parse(lines[i]) as { type?: string };
    } catch {
      continue;
    }
    if (header.type === "event") {
      events.push(JSON.parse(lines[i + 1]) as SentryEvent);
      i += 1;
    } else if (header.type === "transaction" || header.type === "session") {
      i += 1;
    }
  }
  return events;
}

function framesOf(event: SentryEvent): SentryFrame[] {
  return (
    event.exception?.values?.flatMap(
      (value) => value.stacktrace?.frames ?? [],
    ) ?? []
  );
}

describe("real Sentry pipeline for the FFmpeg worker bridge", () => {
  const captured: string[] = [];
  let fetchSpy: { mockRestore: () => void } | undefined;

  afterEach(async () => {
    fetchSpy?.mockRestore();
    fetchSpy = undefined;
    await Sentry.close(500).catch(() => {});
    captured.length = 0;
  });

  it("ships one worker event with the worker frame and a separate page event", async () => {
    (
      globalThis as unknown as { SENTRY_RELEASE?: { id: string } }
    ).SENTRY_RELEASE = { id: "verify-release-3" };

    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
        // Sentry's fetch transport serializes envelopes to a string body.
        if (typeof init?.body === "string") captured.push(init.body);
        return new Response("{}", { status: 200 });
      });

    Sentry.init({
      enabled: true,
      dsn: "https://publickey@127.0.0.1:9/api/4507867732377600",
      integrations: [],
      defaultIntegrations: [],
      tracesSampleRate: 0,
      sendClientReports: false,
    });

    // Coordinates 4:1075 are the worker frame that maps back to
    // @ffmpeg/ffmpeg/dist/esm/worker.js:102 in the uploaded worker map.
    const workerEvent: WorkerErrorEventLike = {
      message: "Uncaught Error: worker evaluation fault",
      filename: WORKER_URL,
      lineno: 4,
      colno: 1075,
    };
    expect(reportFFmpegWorkerError(workerEvent)).toBe(true);

    // The page throws at the same numeric line/column pair but in the entry.
    const pageError = new Error("page fault at same coordinates");
    Object.defineProperty(pageError, "stack", {
      value: `Error: page fault at same coordinates\n    at ${ENTRY_URL}:68:16504`,
      configurable: true,
    });
    Sentry.captureException(pageError);

    await Sentry.flush(3000);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const errorEvents = captured
      .flatMap(parseEnvelope)
      .filter((e) => e.exception);
    expect(errorEvents).toHaveLength(2);

    const workerSent = errorEvents.find((e) =>
      framesOf(e).some((f) =>
        (f.filename ?? "").includes("worker-BzJKLsK6.js"),
      ),
    );
    const pageSent = errorEvents.find((e) =>
      framesOf(e).some((f) => (f.filename ?? "").includes("index-CGmUgYsm.js")),
    );
    expect(workerSent).toBeTruthy();
    expect(pageSent).toBeTruthy();

    const workerFrame = framesOf(workerSent!).find((f) =>
      (f.filename ?? "").includes("worker-BzJKLsK6.js"),
    );
    expect(workerFrame?.lineno).toBe(4);
    expect(workerFrame?.colno).toBe(1075);
    expect(workerSent?.release).toBe("verify-release-3");
    expect(workerSent?.tags?.["yava.ffmpeg_worker_error"]).toBe("1");
    expect(workerSent?.contexts?.ffmpeg_worker).toMatchObject({
      url: WORKER_URL,
      line: 4,
      col: 1075,
    });

    // The two events must not be explainable by the other script's map.
    expect(
      framesOf(workerSent!).some((f) =>
        f.filename?.includes("index-CGmUgYsm.js"),
      ),
    ).toBe(false);
    expect(
      framesOf(pageSent!).some((f) =>
        f.filename?.includes("worker-BzJKLsK6.js"),
      ),
    ).toBe(false);

    const pageFrame = framesOf(pageSent!).find((f) =>
      f.filename?.includes("index-CGmUgYsm.js"),
    );
    expect(pageFrame?.lineno).toBe(68);
    expect(pageFrame?.colno).toBe(16504);
  });
});
