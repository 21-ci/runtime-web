import { Rocket, ShieldCheck, Boxes } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AuthFooter, AuthMark } from "@/components/features/branding/brand";
import { productName, useBranding } from "@/components/features/branding/hooks";
import { LanguageSelect } from "@/components/layout/language-select";
import { hueFor } from "@/components/ui/icon-tile";

const POINTS = [
  { icon: Rocket, key: "deploy" },
  { icon: Boxes, key: "isolate" },
  { icon: ShieldCheck, key: "control" },
] as const;

// Monogram stands in for a logo until the admin uploads one: the product's initial on its own hue,
// never a generic Runtime mark.
function Monogram({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden="true" style={{ background: `var(--tag-${hueFor(name)}-solid)` }} className={`grid size-12 place-items-center rounded-xl text-xl font-semibold text-white shadow-card ${className ?? ""}`}>
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

// AuthShell is the sign-in page frame. From lg up it is a split screen: the product panel on the
// left, the form on the right; below that only the form with the mark above it. The top offset is
// fixed so the heading does not move while async config loads.
function AuthShell({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const { t } = useTranslation("auth");
  const { data } = useBranding();
  const name = productName(data);
  return (
    <main className="grid min-h-dvh bg-panel lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden border-e border-line bg-surface-2 p-10 lg:flex">
        <div aria-hidden="true" className="pointer-events-none absolute -start-24 -top-24 size-96 rounded-full bg-tag-blue-bg opacity-70 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 -end-16 size-96 rounded-full bg-tag-purple-bg opacity-60 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <AuthMark fallback={<Monogram name={name} />} />
          {data?.logo_light_url ? null : <span aria-hidden="true" data-name={name} className="text-lg font-semibold tracking-[-0.01em] before:content-[attr(data-name)]" />}
        </div>
        <div className="relative max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-[-0.02em] text-text">{t("shell.tagline", { product: name })}</h2>
          <ul className="mt-8 flex flex-col gap-4">
            {POINTS.map(({ icon: Icon, key }) => (
              <li key={key} className="flex items-start gap-3 text-sm text-muted">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-surface text-text shadow-card">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="pt-1">{t(`shell.points.${key}`)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div aria-hidden="true" />
      </aside>
      <div className="flex justify-center px-4 pb-10 pt-[10vh] lg:items-center lg:pt-10">
        <div className="w-full max-w-[400px]">
          <div className="mb-7 flex flex-col items-center gap-3 text-center lg:hidden">
            <AuthMark fallback={<Monogram name={name} />} />
          </div>
          <div className="mb-6 flex flex-col gap-1.5 text-center lg:text-start">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-text">{title}</h1>
            {description ? <p className="text-sm text-muted">{description}</p> : null}
          </div>
          <div className="rounded-xl border border-line bg-surface-2 p-6 shadow-card sm:p-7">{children}</div>
          <AuthFooter align="auto" />
          <div className="mt-4 flex justify-center lg:justify-start">
            <LanguageSelect />
          </div>
        </div>
      </div>
    </main>
  );
}

export { AuthShell };
