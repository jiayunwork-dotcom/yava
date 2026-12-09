import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/react";
import {
  reportFFmpegWorkerError,
  type WorkerErrorEventLike,
} from "./ffmpeg-worker-reporting";
import { resolveClientSentryRelease } from "./sentry-release";

const COLLIDING_TAG = "internal-diagnostic-collision-3f6a";

const WORKER_URL = "https://127.0.0.1:4173/assets/worker-BzJKLsK6.js";
const ENTRY_URL = "https://127.0.0.1:4173/assets/index-CGmUgYsm.js";

interface SentryFrame {
  filename?: string;
}
interface SentryEvent {
  release?: string;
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

/**
 * The gated-off branch: VITE_SENTRY_RELEASE is missing/blank or equals the
 * internal SENTRY_RELEASE, so main.tsx initializes the SDK with no release.
 * The fixed build also no longer injects window.SENTRY_RELEASE, so the SDK's
 * own default fallback has no internal tag to pick up. Errors must still be
 * reported (page and worker) and must carry no release at all.
 */
describe("gated-off SENTRY_RELEASE policy through the real SDK pipeline", () => {
  const captured: string[] = [];
  let fetchSpy: { mockRestore: () => void } | undefined;

  afterEach(async () => {
    fetchSpy?.mockRestore();
    fetchSpy = undefined;
    await Sentry.close(500).catch(() => {});
    captured.length = 0;
    delete (globalThis as Record<string, unknown>).SENTRY_RELEASE;
  });

  it("reports page and worker errors without a release when public equals internal", async () => {
    // Simulate the collision the Vite config resolves to "".
    const release = resolveClientSentryRelease(COLLIDING_TAG, COLLIDING_TAG);
    expect(release).toBeUndefined();
    // The production bundle with release.inject: false never sets this global.
    expect(
      (globalThis as Record<string, unknown>).SENTRY_RELEASE,
    ).toBeUndefined();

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

    const workerEvent: WorkerErrorEventLike = {
      message: "Uncaught Error: worker evaluation fault",
      filename: WORKER_URL,
      lineno: 4,
      colno: 1075,
    };
    expect(reportFFmpegWorkerError(workerEvent)).toBe(true);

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
    expect(workerSent?.release).toBeUndefined();
    expect(pageSent?.release).toBeUndefined();

    const wireBody = captured.join("\n");
    expect(wireBody).not.toContain(COLLIDING_TAG);
  });
});
