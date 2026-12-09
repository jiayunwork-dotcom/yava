import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "@/App.tsx";
import AppErrorBoundary from "@/components/AppErrorBoundary.tsx";
import { installFFmpegWorkerReporting } from "@/lib/ffmpeg-worker-reporting.ts";
import { resolveClientSentryRelease } from "@/lib/sentry-release.ts";
import "@/index.css";

const PII_KEYS = { deny: ["forwarded", "-ip", "remote-", "via", "-user"] };

// The production DSN is the default; builds aimed at a Sentry-compatible
// receiver (the upload/event stub used by release verification) override it
// with VITE_SENTRY_DSN.
//
// The release tag for browser events comes from VITE_SENTRY_RELEASE. The Vite
// config has already gated that value against the build-only SENTRY_RELEASE
// (missing/blank or equal to the internal tag becomes ""), so resolving it
// again here only applies the blank/whitespace rule. Both the homepage SDK and
// the FFmpeg worker bridge (which captures through this same SDK init) report
// with this tag; when it is undefined the SDK sends events without a release
// rather than falling back to the build-only internal name (the plugin no
// longer injects window.SENTRY_RELEASE).
const sentryDsn: unknown = import.meta.env.VITE_SENTRY_DSN;
const SENTRY_DSN =
  typeof sentryDsn === "string" && sentryDsn.length > 0
    ? sentryDsn
    : "https://7ecb9144de14ea899c8af041bdb68045@o428318.ingest.us.sentry.io/4507867732377600";

Sentry.init({
  enabled: !import.meta.env.DEV,
  dsn: SENTRY_DSN,
  release: resolveClientSentryRelease(import.meta.env.VITE_SENTRY_RELEASE),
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
