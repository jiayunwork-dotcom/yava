import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Plugin } from "vite";
import {
  findSourceMapReferences,
  isSourceMapFile,
  stripSourceMappingUrl,
} from "./sourcemap-policy.ts";

export interface SanitizeSourceMapOutputResult {
  /** Standalone `.map` files removed, relative to the output directory. */
  removedMaps: string[];
  /** Text assets whose `sourceMappingURL` directives were stripped. */
  strippedFiles: string[];
}

const TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".htm",
]);

function walkFiles(dir: string, onFile: (file: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, onFile);
    else onFile(full);
  }
}

/**
 * Enforce the release invariant on an already-written output directory:
 * delete every standalone source map and strip every sourceMappingURL
 * directive from text assets. Safe to run after the Sentry upload hook has
 * consumed the maps from disk.
 */
export function sanitizeSourceMapOutput(
  distDir: string,
): SanitizeSourceMapOutputResult {
  const removedMaps: string[] = [];
  const strippedFiles: string[] = [];

  walkFiles(distDir, (file) => {
    if (isSourceMapFile(file)) {
      rmSync(file, { force: true });
      removedMaps.push(relative(distDir, file));
    }
  });

  walkFiles(distDir, (file) => {
    const dot = file.lastIndexOf(".");
    if (dot === -1 || !TEXT_EXTENSIONS.has(file.slice(dot))) return;
    const source = readFileSync(file, "utf8");
    if (findSourceMapReferences(source).length === 0) return;
    writeFileSync(file, stripSourceMappingUrl(source));
    strippedFiles.push(relative(distDir, file));
  });

  return { removedMaps, strippedFiles };
}

/**
 * Vite plugin that runs the sanitizer as the final build step. The Sentry
 * plugin's upload runs in `writeBundle`; this `closeBundle` hook runs after
 * it, so uploads still see the maps while the published directory never does.
 */
export function sourceMapGuardPlugin(): Plugin {
  let root = process.cwd();
  let outDir = "dist";

  return {
    name: "yava-enforce-no-public-source-maps",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
    },
    closeBundle() {
      const result = sanitizeSourceMapOutput(resolve(root, outDir));
      if (result.removedMaps.length > 0 || result.strippedFiles.length > 0) {
        console.log(
          `[yava] kept source maps out of dist: removed ${result.removedMaps.length} map(s)` +
            (result.strippedFiles.length > 0
              ? `, stripped references in ${result.strippedFiles.join(", ")}`
              : ""),
        );
      }
    },
  };
}
