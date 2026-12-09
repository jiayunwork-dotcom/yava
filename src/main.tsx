import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "@/App.tsx";
import AppErrorBoundary from "@/components/AppErrorBoundary.tsx";
import { installFFmpegWorkerReporting } from "@/lib/ffmpeg-worker-reporting.ts";
import "@/index.css";

const PII_KEYS = { deny: ["forwarded", "-ip", "remote-", "via", "-user"] };

// The production DSN is the default; builds aimed at a Sentry-compatible
// receiver (the upload/event stub used by release verification) override it
// with VITE_SENTRY_DSN. The release is normally injected into this chunk by the
// Sentry Vite plugin as `window.SENTRY_RELEASE.id`; VITE_SENTRY_RELEASE lets a
// verification build pin the same name it uploaded maps under.
const sentryEnv: { dsn?: string; release?: string } = (() => {
  // import.meta.env values are `any` under Vite's client types; narrow through
  // `unknown` so the Sentry options stay strongly typed.
  const dsn: unknown = import.meta.env.VITE_SENTRY_DSN;
  const release: unknown = import.meta.env.VITE_SENTRY_RELEASE;
  return {
    dsn: typeof dsn === "string" && dsn.length > 0 ? dsn : undefined,
    release:
      typeof release === "string" && release.length > 0 ? release : undefined,
  };
})();

const SENTRY_DSN =
  sentryEnv.dsn ??
  "https://7ecb9144de14ea899c8af041bdb68045@o428318.ingest.us.sentry.io/4507867732377600";

Sentry.init({
  enabled: !import.meta.env.DEV,
  dsn: SENTRY_DSN,
  release: sentryEnv.release,
  integrations: [
    Sentry.browserTracingIntegration(),
    Sentry.replayIntegration(),
  ],
  // Sentry collects any category left out of here, cookies and bodies included.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: PII_KEYS,
    httpBodies: [],
    urlQueryParams: PII_KEYS,
  },
  tracesSampleRate: 1.0,
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0,
});

// The FFmpeg worker owns its own error events and the library never wires
// worker.onerror, so install the bridge before any export can start a worker.
installFFmpegWorkerReporting();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
