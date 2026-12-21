// Whether this build may hold test keys (the in-memory `memory` store and its environment variable).
// build/build.mjs defines __UP_TEST_KEYS__ as false for the shipped bundles, so esbuild replaces every use with
// `false` and drops the memory store and the variable's name from them (2.0.0, WP4 F6; the build and
// test/unit/build/no-test-keys.test.ts check scripts/). Tests run the source without the define: on there.
// Use it only as a plain `if (__UP_TEST_KEYS__)` around the test-only code, so the bundle keeps nothing of it.
declare global {
  // eslint-disable-next-line no-var
  var __UP_TEST_KEYS__: boolean | undefined;
}
if (typeof __UP_TEST_KEYS__ === "undefined") globalThis.__UP_TEST_KEYS__ = true;
export {};
