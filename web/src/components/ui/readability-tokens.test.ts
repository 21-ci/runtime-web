import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const css = readFileSync(resolve(root, "src/index.css"), "utf8");
const tableSrc = readFileSync(resolve(root, "src/components/ui/table.tsx"), "utf8");

function body(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`index.css: no ${selector} block`);
  return css.slice(start, css.indexOf("}", start));
}

function lum(hex: string): number {
  const ch = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const tok = (sel: string, name: string) => body(sel).match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1] as string;

describe("readability tokens", () => {
  it("honours html[data-theme=dark] with the single dark token set", () => {
    expect(css).toMatch(/html\[data-theme="dark"\][^{]*\.dark\s*\{/);
  });

  it("defines compact and comfortable density rows", () => {
    const compact = body('html[data-density="compact"]');
    const comfortable = body('html[data-density="comfortable"]');
    const px = (s: string) => Number(s.match(/--row-h:\s*(\d+)px/)?.[1]);
    expect(px(compact)).toBeLessThan(px(comfortable));
    expect(tableSrc).toContain("var(--row-h");
  });

  it("keeps touch controls at least 40px on coarse pointers, in every density", () => {
    const m = css.match(/@media \(pointer: coarse\)[^{]*\{[\s\S]*?min-height:\s*(\d+)px/);
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(40);
  });

  it("focus ring is a solid colour with 3:1 non-text contrast on the page background", () => {
    expect(ratio(tok(":root,\n.light", "focus"), tok(":root,\n.light", "bg"))).toBeGreaterThanOrEqual(3);
    expect(ratio(tok(".dark", "focus"), tok(".dark", "bg"))).toBeGreaterThanOrEqual(3);
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\)/);
  });
});
