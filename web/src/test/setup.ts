import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";

import { resetApiForTests } from "@/lib/api";
// English resources are bundled, so i18n is ready synchronously and tests match English text.
import { DEFAULT_PREFERENCES, PREFERENCES_KEY_PREFIX, PREFERENCES_VERSION } from "@/lib/preferences";
import { i18n, LANGUAGE_STORAGE_KEY } from "@/lib/i18n";

import { server } from "./msw";
import { FakeEventSource } from "@/components/features/logs/fake-event-source";

// Route integration tests mount the overview's live logs as well as its header.
globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

// Safety net only: tests await the specific state they need, and this bounds the wait when the
// machine is loaded (lazy route chunks, parallel workers, coverage instrumentation).
configure({ asyncUtilTimeout: 10_000 });

// jsdom has no IntersectionObserver, which the library's reveal animations use.
window.IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
} as unknown as typeof IntersectionObserver;

// jsdom gaps: sonner reads matchMedia for theme="system", and router scroll restoration calls scrollTo.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
window.scrollTo = () => {};
// Tab strips scroll their active tab into view with Element.scrollTo, which jsdom does not implement.
if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}
// cmdk scrolls the active item into view, which jsdom does not implement.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
// cmdk measures its list with ResizeObserver, which jsdom does not provide.
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// Radix Select pointer handling needs pointer capture, which jsdom does not implement.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
}

// The welcome dialog is modal: a fixture user starts with it done so route tests see the page.
// Tests of the welcome itself clear storage first.
beforeEach(() => {
  for (const id of ["usr_1", "usr_2", "usr_3"]) {
    localStorage.setItem(
      PREFERENCES_KEY_PREFIX + id,
      JSON.stringify({ ...DEFAULT_PREFERENCES, v: PREFERENCES_VERSION, onboarded: true }),
    );
  }
});

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

// Module-level state in lib/api must not leak between tests: each test starts signed out, with the
// default browser navigator, and no sign-out hook. renderAt installs its own per test.
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetApiForTests();
  try {
    localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  } catch {
    // Storage unavailable in this environment: nothing to reset.
  }
  if (i18n.language !== "en") void i18n.changeLanguage("en");
});

afterAll(() => {
  server.close();
});
