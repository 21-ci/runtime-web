// Version comparison and release picking shared by the update check and the notices.

const VERSION = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
// The version from a tag is pasted into a root shell by an admin, so only digits and dots get through.
export const STABLE_TAG = /^v?\d{1,9}\.\d{1,9}\.\d{1,9}$/;

function parse(v: string): { core: [number, number, number]; pre: boolean } | null {
  const m = VERSION.exec(v);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: v.replace(/\+.*$/, "").includes("-") };
}

/** Negative, zero or positive like a sort comparator; null when either side is not a version ("dev"). */
export function compareVersions(a: string, b: string): number | null {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (const i of [0, 1, 2] as const) {
    if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  }
  return Number(y.pre) - Number(x.pre);
}

export interface LatestRelease {
  version: string;
  tag: string;
}

/** The highest stable release. GitHub's own "latest" follows creation date, so a backport would win there. */
export function pickLatest(releases: unknown[]): LatestRelease | null {
  let best: LatestRelease | null = null;
  for (const r of releases) {
    const { tag_name: tag, draft, prerelease } = (r ?? {}) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown };
    if (typeof tag !== "string" || draft === true || prerelease === true || !STABLE_TAG.test(tag)) continue;
    const version = tag.replace(/^v/, "");
    if (!best || (compareVersions(version, best.version) ?? 0) > 0) best = { version, tag };
  }
  return best;
}

