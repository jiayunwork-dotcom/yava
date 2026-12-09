import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  normalizeSentryRelease,
  resolveClientSentryRelease,
  resolveUploadSentryRelease,
} from "./sentry-release.ts";

const PUBLIC_TAG = "public-release-9f3c";
const INTERNAL_TAG_A = "internal-diagnostic-a-7c21";
const INTERNAL_TAG_B = "internal-diagnostic-b-4e88";

describe("normalizeSentryRelease", () => {
  it("trims and keeps a non-blank tag", () => {
    expect(normalizeSentryRelease("  public-tag  ")).toBe("public-tag");
    expect(normalizeSentryRelease("\tpublic-tag\n")).toBe("public-tag");
  });

  it.each([undefined, null, "", "   ", "\n\t ", 42, true, {}, []])(
    "returns undefined for missing, blank, or non-string value %#",
    (value) => {
      expect(normalizeSentryRelease(value)).toBeUndefined();
    },
  );
});

describe("resolveClientSentryRelease", () => {
  it("uses a valid public tag that differs from the internal tag", () => {
    expect(resolveClientSentryRelease(PUBLIC_TAG, INTERNAL_TAG_A)).toBe(
      PUBLIC_TAG,
    );
    // The same fixed public tag must survive a change of the internal value,
    // which is what makes the two verification builds byte-identical.
    expect(resolveClientSentryRelease(PUBLIC_TAG, INTERNAL_TAG_B)).toBe(
      PUBLIC_TAG,
    );
  });

  it("accepts a valid public tag when no internal tag is configured", () => {
    expect(resolveClientSentryRelease(PUBLIC_TAG)).toBe(PUBLIC_TAG);
    expect(resolveClientSentryRelease(PUBLIC_TAG, undefined)).toBe(PUBLIC_TAG);
    expect(resolveClientSentryRelease(PUBLIC_TAG, "")).toBe(PUBLIC_TAG);
    expect(resolveClientSentryRelease(PUBLIC_TAG, "   ")).toBe(PUBLIC_TAG);
  });

  it("omits the release when the public tag is missing or blank", () => {
    expect(
      resolveClientSentryRelease(undefined, INTERNAL_TAG_A),
    ).toBeUndefined();
    expect(resolveClientSentryRelease(null, INTERNAL_TAG_A)).toBeUndefined();
    expect(resolveClientSentryRelease("", INTERNAL_TAG_A)).toBeUndefined();
    expect(resolveClientSentryRelease("   ", INTERNAL_TAG_A)).toBeUndefined();
    expect(resolveClientSentryRelease("\n\t", INTERNAL_TAG_A)).toBeUndefined();
  });

  it("omits the release when the public tag equals the internal tag", () => {
    expect(
      resolveClientSentryRelease(INTERNAL_TAG_A, INTERNAL_TAG_A),
    ).toBeUndefined();
    // Comparison is on trimmed values, so whitespace padding cannot smuggle
    // the internal tag into the public channel.
    expect(
      resolveClientSentryRelease(`  ${INTERNAL_TAG_A}  `, INTERNAL_TAG_A),
    ).toBeUndefined();
    expect(
      resolveClientSentryRelease(INTERNAL_TAG_A, ` ${INTERNAL_TAG_A} `),
    ).toBeUndefined();
  });

  it("returns the trimmed public tag rather than its padded form", () => {
    expect(
      resolveClientSentryRelease(`  ${PUBLIC_TAG}  `, INTERNAL_TAG_A),
    ).toBe(PUBLIC_TAG);
  });

  it("never returns the internal tag through the public resolver", () => {
    for (const internal of [INTERNAL_TAG_A, INTERNAL_TAG_B]) {
      expect(resolveClientSentryRelease(internal, internal)).not.toBe(internal);
      expect(resolveClientSentryRelease(internal, internal)).toBeUndefined();
    }
  });
});

describe("resolveUploadSentryRelease", () => {
  it("keeps the internal tag for release creation and map uploads", () => {
    expect(resolveUploadSentryRelease(INTERNAL_TAG_A)).toBe(INTERNAL_TAG_A);
    expect(resolveUploadSentryRelease(` ${INTERNAL_TAG_B} `)).toBe(
      INTERNAL_TAG_B,
    );
  });

  it("returns undefined when the internal tag is absent or blank", () => {
    expect(resolveUploadSentryRelease(undefined)).toBeUndefined();
    expect(resolveUploadSentryRelease(null)).toBeUndefined();
    expect(resolveUploadSentryRelease("")).toBeUndefined();
    expect(resolveUploadSentryRelease("   ")).toBeUndefined();
  });
});

describe("vite.config release wiring", () => {
  const configPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "vite.config.ts",
  );
  const configSource = readFileSync(configPath, "utf8");

  it("disables Sentry release injection so SENTRY_RELEASE never enters dist", () => {
    // `inject: false` is the option that switches off the plugin's
    // `window.SENTRY_RELEASE = { id: <internal> }` chunk injection.
    expect(configSource).toMatch(/release:\s*\{[^}]*inject:\s*false/);
  });

  it("routes the internal env through the upload-only resolver and gates the client env", () => {
    expect(configSource).toContain("resolveUploadSentryRelease");
    expect(configSource).toContain("resolveClientSentryRelease");
    expect(configSource).toMatch(
      /process\.env\.VITE_SENTRY_RELEASE\s*=\s*clientSentryRelease \?\? ""/,
    );
    // The raw internal variable is only read into the upload release name.
    expect(configSource).toContain("process.env.SENTRY_RELEASE");
  });
});
