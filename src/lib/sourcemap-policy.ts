/**
 * Pure helpers for the "no public source maps" release invariant.
 *
 * The build generates maps so Sentry can upload and symbolicate them, but the
 * files handed to the public must never contain a standalone `.map` and the
 * shipped JS/CSS/HTML must not point at one. The Vite config's final sweep and
 * the unit tests both use these functions, so the rule is tested without a
 * build.
 */

/** A standalone source map file name, e.g. `index-B6lsPzNU.js.map`. */
export const SOURCE_MAP_FILE_RE = /\.map$/i;

/**
 * Matches a `sourceMappingURL` directive in either comment shape:
 * - `//# sourceMappingURL=index.js.map` (JavaScript line comment)
 * - `/*# sourceMappingURL=index.css.map *\/` (CSS/block comment)
 * - the same directives pointing at an inline `data:application/json,...` map.
 *
 * The line directive stops at whitespace or a quote; the block directive
 * consumes its closing comment delimiter as well.
 */
const LINE_DIRECTIVE_RE = /\/\/[#@]\s*sourceMappingURL=[^\s'"]*/gi;
const BLOCK_DIRECTIVE_RE = /\/\*[#@]\s*sourceMappingURL=[\s\S]*?\*\/\s*/gi;

/** Strip every sourceMappingURL directive from shipped JavaScript or CSS. */
export function stripSourceMappingUrl(source: string): string {
  return (
    source
      .replace(BLOCK_DIRECTIVE_RE, "")
      .replace(LINE_DIRECTIVE_RE, "")
      // Removing a line directive can leave the newline it shared with the
      // final code; collapse only the trailing blank lines this creates.
      .replace(/\n{3,}$/g, "\n\n")
  );
}

/** Every sourceMappingURL reference still present in a file's text. */
export function findSourceMapReferences(source: string): string[] {
  const found: string[] = [];
  const patterns = [LINE_DIRECTIVE_RE, BLOCK_DIRECTIVE_RE];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) found.push(match[0]);
  }
  return found;
}

/** Whether a path is a standalone source map asset. */
export function isSourceMapFile(filePath: string): boolean {
  return SOURCE_MAP_FILE_RE.test(filePath);
}
