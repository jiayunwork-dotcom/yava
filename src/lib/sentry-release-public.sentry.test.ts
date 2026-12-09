import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/react";
import {
  reportFFmpegWorkerError,
  type WorkerErrorEventLike,
} from "./ffmpeg-worker-reporting";
import { resolveClientSentryRelease } from "./sentry-release";

const PUBLIC_TAG = "public-release-pipeline-1a2b";
const INTERNAL_TAG = "internal-diagnostic-pipeline-9z8y";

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

describe("public SENTRY_RELEASE policy through the real SDK pipeline", () => {
  const captured: string[] = [];
  let fetchSpy: { mockRestore: () => void } | undefined;

  afterEach(async () => {
    fetchSpy?.mockRestore();
    fetchSpy = undefined;
    await Sentry.close(500).catch(() => {});
    captured.length = 0;
  });

  it("tags page and FFmpeg worker events with the distinct public tag and never wires the internal tag", async () => {
    // Exactly what vite.config.ts hands to main.tsx after gating: the public
    // tag is valid and differs from the build-only internal tag.
    const release = resolveClientSentryRelease(PUBLIC_TAG, INTERNAL_TAG);
    expect(release).toBe(PUBLIC_TAG);

    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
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
      release,
    });

    // Coordinates 4:1075 are the worker frame the uploaded worker map resolves.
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

    expect(workerSent?.release).toBe(PUBLIC_TAG);
    expect(pageSent?.release).toBe(PUBLIC_TAG);
    expect(workerSent?.tags?.["yava.ffmpeg_worker_error"]).toBe("1");
    expect(workerSent?.contexts?.ffmpeg_worker).toMatchObject({
      url: WORKER_URL,
      line: 4,
      col: 1075,
    });

    // The internal diagnostic tag must not travel on the browser wire at all.
    const wireBody = captured.join("\n");
    expect(wireBody).toContain(PUBLIC_TAG);
    expect(wireBody).not.toContain(INTERNAL_TAG);
  });
});
