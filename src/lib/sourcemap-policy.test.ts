import { describe, expect, it } from "vitest";
import {
  findSourceMapReferences,
  isSourceMapFile,
  stripSourceMappingUrl,
} from "./sourcemap-policy";

describe("sourcemap policy", () => {
  it("recognizes standalone map files", () => {
    expect(isSourceMapFile("assets/index-abc123.js.map")).toBe(true);
    expect(isSourceMapFile("/dist/assets/worker-x_y.js.map")).toBe(true);
    expect(isSourceMapFile("assets/index-abc123.js")).toBe(false);
    expect(isSourceMapFile("assets/index.css")).toBe(false);
  });

  it("strips the JavaScript line directive and keeps the code", () => {
    const source = "const x=1;\n//# sourceMappingURL=index-abc.js.map\n";
    const stripped = stripSourceMappingUrl(source);
    expect(stripped).not.toContain("sourceMappingURL");
    expect(stripped).toContain("const x=1;");
    expect(findSourceMapReferences(source)).toHaveLength(1);
    expect(findSourceMapReferences(stripped)).toHaveLength(0);
  });

  it("strips the CSS block directive including its closing delimiter", () => {
    const source = ".a{color:red}\n/*# sourceMappingURL=index-def.css.map */\n";
    const stripped = stripSourceMappingUrl(source);
    expect(stripped).not.toContain("sourceMappingURL");
    expect(stripped).not.toContain("*/");
    expect(stripped).toContain(".a{color:red}");
  });

  it("strips an inline data-URI map directive", () => {
    const source =
      "console.log(1);\n//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozfQ==\n";
    const stripped = stripSourceMappingUrl(source);
    expect(stripped).not.toContain("sourceMappingURL");
    expect(stripped).not.toContain("base64");
    expect(stripped).toContain("console.log(1);");
  });

  it("leaves ordinary code and comments untouched", () => {
    const source =
      "// sourceMappingURL is only special as a directive\nconst f = (x) => x.map((n) => n + 1);\n";
    // The prose comment starts with "// sourceMappingURL" but lacks the #/@
    // marker, so the directive regex must not match it.
    expect(findSourceMapReferences(source)).toHaveLength(0);
    expect(stripSourceMappingUrl(source)).toBe(source);
  });

  it("finds both directive shapes in one file", () => {
    const source = [
      "a();",
      "//# sourceMappingURL=a.js.map",
      "b();",
      "/*# sourceMappingURL=b.css.map */",
    ].join("\n");
    expect(findSourceMapReferences(source)).toHaveLength(2);
  });
});
