/**
 * Release-tag policy for the two Sentry identities in a yava build.
 *
 * The build carries two distinct release names and they must never be mixed:
 *
 * - The **internal diagnostic release** comes from `SENTRY_RELEASE` in the
 *   build environment. The Sentry Vite plugin uses it to create the release
 *   and upload the homepage and FFmpeg worker source maps to the diagnostic
 *   receiver. It is build-only: the plugin's release injection is disabled
 *   (`release.inject: false`) and nothing here serializes it into the visitor
 *   bundle.
 * - The **public release** comes from `VITE_SENTRY_RELEASE` and is the tag
 *   attached to browser error events. The page SDK in `main.tsx` and the
 *   FFmpeg worker bridge (which reports through that same SDK init) both use
 *   the value resolved here.
 *
 * A public tag is only accepted when it is non-blank and differs from the
 * internal tag. If it is missing, blank, or equal to the internal value, the
 * SDK is initialized without a release and errors are still reported; using
 * the internal value as the public tag would otherwise ship it to every
 * visitor. When no internal tag is configured, any valid public tag works.
 */

/** Trim a release candidate, returning `undefined` for missing/blank values. */
export function normalizeSentryRelease(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolve the release tag the visitor-facing Sentry SDK should send on events
 * for both the homepage and the FFmpeg worker bridge.
 *
 * @param publicRelease Raw `VITE_SENTRY_RELEASE` value (client env or the
 *   build environment).
 * @param internalRelease Raw `SENTRY_RELEASE` value, known only to the build
 *   config. Omit it when resolving on the client, where the internal tag is
 *   intentionally unavailable; the Vite config already applies the
 *   collision rule before exposing the public value to `import.meta.env`.
 */
export function resolveClientSentryRelease(
  publicRelease: unknown,
  internalRelease: unknown = undefined,
): string | undefined {
  const publicTag = normalizeSentryRelease(publicRelease);
  if (publicTag === undefined) return undefined;
  const internalTag = normalizeSentryRelease(internalRelease);
  if (internalTag !== undefined && publicTag === internalTag) return undefined;
  return publicTag;
}

/**
 * Resolve the release name used for build-time release creation and source
 * map uploads. The value is allowed to be undefined so the plugin can fall
 * back to its own release detection; with no upload credentials the plugin
 * skips every network request regardless.
 */
export function resolveUploadSentryRelease(
  internalRelease: unknown,
): string | undefined {
  return normalizeSentryRelease(internalRelease);
}
