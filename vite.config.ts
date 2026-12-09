import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sourceMapGuardPlugin } from "./src/lib/sourcemap-guard.ts";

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
const sentryRelease = process.env.SENTRY_RELEASE;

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
        // HEAD SHA and injects the same name into the entry as
        // window.SENTRY_RELEASE, which the Sentry SDK picks up for events.
        name: sentryRelease,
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
