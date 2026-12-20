import { DEFAULT_PREFERENCES, PREFERENCES_KEY_PREFIX, PREFERENCES_VERSION } from "@/lib/preferences";

// markOnboarded records the welcome as done for the fixture users, for tests that clear storage.
export function markOnboarded() {
  for (const id of ["usr_1", "usr_2", "usr_3"]) {
    localStorage.setItem(
      PREFERENCES_KEY_PREFIX + id,
      JSON.stringify({ ...DEFAULT_PREFERENCES, v: PREFERENCES_VERSION, onboarded: true }),
    );
  }
}
