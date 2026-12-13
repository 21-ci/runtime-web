import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { setProductTitle } from "@/lib/document-title";
import { hueFor } from "@/components/ui/icon-tile";
import { cn } from "@/lib/utils";

import { isBranded, productName, UPSTREAM_NAME, useBranding, type Branding } from "./hooks";

// The first paint already carries the brand: the server renders index.html with the product
// name in <title> and the uploaded icon (else the bundled favicon.svg), and links
// /api/branding/theme.css. BrandingEffects keeps the document in step after an admin saves:
// the tab title, the favicon and a fresh theme.css (the etag busts the browser cache).
/**
 * The bundled favicon (web/public/favicon.svg), used while no icon is uploaded. Absolute, because a relative path
 * resolves against the current route where the page has no <base href>; under a path route the server's base wins.
 */
export function defaultIcon(): string {
  const base = document.querySelector("base")?.getAttribute("href") ?? "/";
  return `${base.endsWith("/") ? base : `${base}/`}favicon.svg`;
}

/** The tab icon while no icon is uploaded: the product's initial on its own hue, not the bundled Runtime mark. */
function monogramIcon(name: string): string {
  const fill = getComputedStyle(document.documentElement).getPropertyValue(`--tag-${hueFor(name)}-solid`).trim() || "#6366f1";
  const letter = (name.trim()[0] ?? "R").toUpperCase().replace(/[<>&"']/g, "R");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${fill}"/><text x="16" y="22.5" text-anchor="middle" font-family="system-ui,sans-serif" font-size="19" font-weight="600" fill="#fff">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function BrandingEffects() {
  const { data } = useBranding();
  const name = productName(data);
  const etag = data?.etag;
  const icon = data?.icon_url ?? null;

  useEffect(() => {
    setProductTitle(name);
  }, [name]);

  useEffect(() => {
    if (!etag) return;
    const link = document.querySelector<HTMLLinkElement>("link[data-brand-theme]");
    if (!link) return;
    const url = new URL(link.href, document.baseURI);
    if (url.searchParams.get("v") === etag) return;
    url.searchParams.set("v", etag);
    link.href = url.pathname + url.search;
  }, [etag]);

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    const href = icon ?? (data ? monogramIcon(name) : defaultIcon());
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
  }, [icon, data, name]);

  return null;
}

/** The light logo, swapped for the dark one (or the light one again) under .dark. */
export function BrandLogo({ branding, className }: { branding: Branding; className?: string }) {
  const light = branding.logo_light_url;
  if (!light) return null;
  const dark = branding.logo_dark_url ?? light;
  const alt = productName(branding);
  return (
    <>
      <img src={light} alt={alt} className={cn("block w-auto object-contain dark:hidden", className)} />
      <img src={dark} alt={alt} className={cn("hidden w-auto object-contain dark:block", className)} />
    </>
  );
}

/** Auth pages: the brand logo, else the brand icon, else `fallback`. */
export function AuthMark({ fallback }: { fallback: ReactNode }) {
  const { data } = useBranding();
  if (data?.logo_light_url) return <BrandLogo branding={data} className="h-10 max-w-[240px]" />;
  if (data?.icon_url) return <img src={data.icon_url} alt={productName(data)} className="size-12 rounded-xl object-contain" />;
  return <>{fallback}</>;
}

/** The auth page footer: the product name, plus "Powered by" unless the admin hid it. */
export function AuthFooter({ align = "center" }: { align?: "center" | "start" | "auto" }) {
  const { data } = useBranding();
  const { t } = useTranslation("branding");
  const branded = isBranded(data);
  return (
    <p className={cn("text-[12px] text-muted", align === "center" ? "mt-6 text-center" : align === "auto" ? "mt-6 text-center lg:text-start" : "text-start")}>
      {productName(data)}
      {branded && !data?.hide_powered_by ? <span> {t("poweredBy", { name: UPSTREAM_NAME })}</span> : null}
    </p>
  );
}

/** A brand row at the top of the sidebar, only when the instance is branded. */
export function SidebarBrand() {
  const { data } = useBranding();
  if (!data || !isBranded(data)) return null;
  return (
    <div className="mb-1.5 flex h-8 min-w-0 items-center gap-2 px-1.5" data-testid="sidebar-brand">
      {data.logo_light_url ? (
        <BrandLogo branding={data} className="h-7 max-w-[190px]" />
      ) : (
        <>
          {data.icon_url ? <img src={data.icon_url} alt="" className="size-6 rounded-md object-contain" /> : null}
          <span className="truncate text-sm font-semibold">{productName(data)}</span>
        </>
      )}
    </div>
  );
}
