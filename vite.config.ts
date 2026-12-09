import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sourceMapGuardPlugin } from "./src/lib/sourcemap-guard.ts";
import {
  resolveClientSentryRelease,
  resolveUploadSentryRelease,
} from "./src/lib/sentry-release.ts";

// The Sentry plugin also reads `.env.sentry-build-plugin` (gitignored) when its
// factory runs. Load it first so credentials supplied in that file are visible
// to the env-driven options below, exactly like real process environment.
const sentryEnvFile = join(import.meta.dirname, ".env.sentry-build-plugin");
if (existsSync(sentryEnvFile)) {
  try {
    process.loadEnvFile(sentryEnvFile);
  } catch {
    // A malformed file is surfaced by the Sentry plugin's own dotenv reader.
  }
}

/**
 * Sentry upload configuration is entirely environment driven so that a build
 * without credentials is a plain, successful build that makes zero upload
 * requests. The defaults keep the repository's real org/project for the
 * maintainer's normal build; CI or a verification stub overrides them.
 */
const sentryOrg = process.env.SENTRY_ORG ?? "vdeantoni";
const sentryProject = process.env.SENTRY_PROJECT ?? "yava";
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
const sentryUrl = process.env.SENTRY_URL;
// The internal diagnostic release is used ONLY for release creation and the
// source-map upload below. It must never be embedded in the visitor bundle, so
// the Sentry plugin's own release injection is switched off (`inject: false`).
const sentryRelease = resolveUploadSentryRelease(process.env.SENTRY_RELEASE);

// Gate the public tag against the internal one HERE, in Node, before Vite builds
// `import.meta.env`. Vite's env loader copies every `VITE_*` variable from
// process.env into `config.env` (process env wins over `.env` files), and the
// client entry reads `import.meta.env.VITE_SENTRY_RELEASE`, so replacing the
// raw candidate with the resolved value is what keeps the internal tag out of
// `dist` while letting a valid distinct public tag reach the SDK. When the
// public tag is missing/blank or collides with the internal tag this becomes
// the empty string and `main.tsx` initializes Sentry without a release. Because
// the resolved value depends only on `VITE_SENTRY_RELEASE`, two builds that
// differ only in `SENTRY_RELEASE` emit byte-identical `dist`.
const clientSentryRelease = resolveClientSentryRelease(
  process.env.VITE_SENTRY_RELEASE,
  sentryRelease,
);
process.env.VITE_SENTRY_RELEASE = clientSentryRelease ?? "";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    basicSsl(),
    ...sentryVitePlugin({
      org: sentryOrg,
      project: sentryProject,
      // Undefined when SENTRY_AUTH_TOKEN is absent: the plugin logs a warning
      // and skips release creation and every upload, so the no-config build
      // performs zero uploads and still succeeds.
      authToken: sentryAuthToken,
      url: sentryUrl,
      telemetry: false,
      release: {
        // Explicit SENTRY_RELEASE wins; otherwise the plugin resolves the git
        // HEAD SHA for the upload release. This name is upload-only: the
        // plugin must not inject it as `window.SENTRY_RELEASE` into the
        // shipped entry (that injection used to leak the internal tag into
        // the visitor-facing homepage script). Browser events get their tag
        // from the gated VITE_SENTRY_RELEASE value exposed to main.tsx.
        name: sentryRelease,
        // Never serialize the internal upload release into the bundle. The
        // public release is passed to Sentry.init explicitly from the gated
        // client env instead.
        inject: false,
        // Commit association needs git/API calls the source-map verification
        // does not use; keep the build focused on the maps.
        setCommits: false,
        /**
         * Release-based directory upload. This scans `dist/assets` from disk
         * and therefore covers the FFmpeg worker chunk even though Vite builds
         * that worker in a separate Rolldown pass whose plugins are
         * `worker.plugins`; the Sentry chunk hooks never see it as a bundle
         * chunk. Both the page entry and `worker-[hash].js` plus their maps are
         * uploaded under the same release.
         *
         * `urlPrefix` aligns the artifact URLs with the paths the published
         * scripts actually serve from (`/assets/...`), so a worker error frame
         * at `https://host/assets/worker-[hash].js:line:col` resolves to the
         * uploaded worker map independently of the entry map.
         */
        uploadLegacySourcemaps: [
          {
            paths: ["dist/assets"],
            ext: [".js", ".map"],
            ignore: ["**/node_modules/**"],
            urlPrefix: "~/assets/",
          },
        ],
      },
      // The modern debug-id upload re-prepares only the main entry chunk and
      // cannot see the separately-built worker; the legacy directory upload
      // above is the single upload path for both scripts. Debug ID injection
      // into the artifacts stays enabled for Sentry's stack correlation.
      sourcemaps: {
        disable: "disable-upload",
      },
    }),
    // Final guarantee: delete every .map and strip sourceMappingURL directives
    // from dist after the upload hook has consumed them.
    sourceMapGuardPlugin(),
  ],

  server: {
    port: 3000,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },

  resolve: {
    alias: {
      "@": import.meta.dirname + "/src",
    },
  },

  optimizeDeps: {
    exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util"],
  },

  build: {
    // Generate maps for the Sentry upload but as "hidden": no
    // sourceMappingURL comment is appended, so nothing in the shipped JS/CSS
    // references a map. The guard plugin deletes the map files after the
    // upload hook has consumed them.
    sourcemap: "hidden",
  },
});
