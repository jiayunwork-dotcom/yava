import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeSourceMapOutput } from "./sourcemap-guard";

describe("sanitizeSourceMapOutput", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("removes every standalone map and strips every reference", () => {
    dir = mkdtempSync(join(tmpdir(), "yava-guard-"));
    const assets = join(dir, "assets");
    mkdirSync(assets, { recursive: true });
    mkdirSync(join(dir, "nested"), { recursive: true });

    // Page entry with a visible reference (the sweep must strip it even if
    // the bundler ever emits one).
    writeFileSync(
      join(assets, "index-abc123.js"),
      "const app=1;\n//# sourceMappingURL=index-abc123.js.map\n",
    );
    writeFileSync(
      join(assets, "index-abc123.js.map"),
      '{"version":3,"sources":["../../src/main.tsx"]}',
    );
    // FFmpeg worker chunk and its map.
    writeFileSync(
      join(assets, "worker-BzJKLsK6.js"),
      "self.onmessage=()=>{};\n//# sourceMappingURL=worker-BzJKLsK6.js.map\n",
    );
    writeFileSync(
      join(assets, "worker-BzJKLsK6.js.map"),
      '{"version":3,"sources":["../../node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js"]}',
    );
    // CSS map with a block directive.
    writeFileSync(
      join(assets, "index-def456.css"),
      ".a{color:red}\n/*# sourceMappingURL=index-def456.css.map */\n",
    );
    writeFileSync(join(assets, "index-def456.css.map"), '{"version":3}');
    // HTML references only the JS bundle and stylesheet, never a map.
    writeFileSync(
      join(dir, "index.html"),
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>\n<link rel="stylesheet" href="/assets/index-def456.css" />\n',
    );
    // A map in a nested directory must be found too.
    writeFileSync(join(dir, "nested", "deep.js.map"), "{}");

    const result = sanitizeSourceMapOutput(dir);

    expect(result.removedMaps.sort()).toEqual(
      [
        join("assets", "index-abc123.js.map"),
        join("assets", "index-def456.css.map"),
        join("assets", "worker-BzJKLsK6.js.map"),
        join("nested", "deep.js.map"),
      ].sort(),
    );
    for (const map of [
      join(assets, "index-abc123.js.map"),
      join(assets, "worker-BzJKLsK6.js.map"),
      join(assets, "index-def456.css.map"),
      join(dir, "nested", "deep.js.map"),
    ]) {
      expect(existsSync(map)).toBe(false);
    }

    const indexJs = readFileSync(join(assets, "index-abc123.js"), "utf8");
    expect(indexJs).toContain("const app=1;");
    expect(indexJs).not.toContain("sourceMappingURL");

    const workerJs = readFileSync(join(assets, "worker-BzJKLsK6.js"), "utf8");
    expect(workerJs).toContain("self.onmessage");
    expect(workerJs).not.toContain("sourceMappingURL");

    const css = readFileSync(join(assets, "index-def456.css"), "utf8");
    expect(css).toContain(".a{color:red}");
    expect(css).not.toContain("sourceMappingURL");

    // HTML is untouched because it never referenced a map.
    expect(readFileSync(join(dir, "index.html"), "utf8")).toContain(
      "/assets/index-abc123.js",
    );
    expect(result.strippedFiles.sort()).toEqual(
      [
        join("assets", "index-abc123.js"),
        join("assets", "index-def456.css"),
        join("assets", "worker-BzJKLsK6.js"),
      ].sort(),
    );
  });

  it("is a no-op on an already-clean output", () => {
    dir = mkdtempSync(join(tmpdir(), "yava-guard-"));
    writeFileSync(join(dir, "index.js"), "const clean=1;\n");
    const result = sanitizeSourceMapOutput(dir);
    expect(result).toEqual({ removedMaps: [], strippedFiles: [] });
    expect(readFileSync(join(dir, "index.js"), "utf8")).toBe(
      "const clean=1;\n",
    );
  });
});
