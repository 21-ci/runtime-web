import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { Gauge, GitBranch, Globe, Settings, Shield, SlidersHorizontal, TriangleAlert, Wrench, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AccessSection } from "@/components/features/app-settings/access";
import { BundleSection } from "@/components/features/app-settings/bundle";
import { CallersSection } from "@/components/features/app-settings/callers";
import { DangerZone } from "@/components/features/app-settings/danger-zone";
import { EgressSection } from "@/components/features/app-settings/egress";
import { IngressSection } from "@/components/features/app-settings/ingress";
import { LimitsSection } from "@/components/features/app-settings/limits";
import { InstancesNotice } from "@/components/features/app-settings/instances-notice";
import { StatusPill } from "@/components/features/app-settings/status-pill";
import { useAppDetail } from "@/components/features/app-settings/api";
import { WriteAccess } from "@/components/features/app-settings/shared";
import { DomainsPanel } from "@/components/features/domains/domains-panel";
import { GitSettings } from "@/components/features/git/git-settings";
import { DataEventsCard } from "@/components/features/triggers/data-events-card";
import { QueryError } from "@/components/features/empty/query-error";
import { PageBody } from "@/components/layout/app-shell";
import { SettingsRow as AdvancedRow, SettingsRows } from "@/components/layout/settings-section";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { CopyButton } from "@/components/ui/url-bar";
import { useCan } from "@/hooks/authz";
import { cn } from "@/lib/utils";

const SECTION_IDS = ["general", "access", "limits", "git", "integrations", "advanced", "danger"] as const;
type SectionId = (typeof SECTION_IDS)[number];

export const Route = createFileRoute("/$org/apps/$app/settings")({
  validateSearch: (s: Record<string, unknown>): { section?: SectionId } =>
    SECTION_IDS.includes(s.section as SectionId) ? { section: s.section as SectionId } : {},
  component: AppSettingsPage,
});

// Settings are grouped into sections, one shown at a time, so the page stays short and each block
// keeps its own save. Each section saves its own block with the etag it was loaded with (If-Match),
// so a stale save is refused rather than overwriting. Write controls are shown only to roles that
// hold the action (viewers see a read-only page). Danger zone appears only for roles that can delete.
type SectionDef = {
  id: SectionId;
  labelKey: `nav.${SectionId}`;
  hintKey: `nav.${SectionId}Hint`;
  icon: LucideIcon;
};

function AppSettingsPage() {
  const { org, app } = Route.useParams();
  const navigate = useNavigate();
  const { t } = useTranslation(["app-settings", "common"]);
  const detail = useAppDetail(org, app);
  const can = useCan(org, detail.data?.project);
  const search = Route.useSearch();
  // In the URL, so a link can open a section and a reload stays on it.
  const section: SectionId = search.section ?? "general";
  const listRef = useRef<HTMLUListElement>(null);
  // On a narrow screen the sub-nav scrolls sideways: keep the current section visible.
  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !el) return;
    list.scrollTo({ left: Math.max(0, el.offsetLeft - 16 - list.offsetLeft), behavior: "auto" });
  }, [section, detail.isPending]);
  // Each section owns its form state, which a section switch or a route change discards. Any edit marks the page
  // dirty and a submit clears it, so leaving with unsaved edits asks first.
  const [dirty, setDirty] = useState(false);
  // A submit only clears the guard once a save succeeds; a failed save leaves the edits guarded.
  const submitted = useRef(false);
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((e) => {
        if (!submitted.current || e.type !== "updated") return;
        const status = e.mutation.state.status;
        if (status === "success") setDirty(false);
        if (status === "success" || status === "error") submitted.current = false;
      }),
    [queryClient],
  );
  const blocker = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: () => dirty, withResolver: true });
  const setSection = (id: SectionId) => void navigate({ to: ".", search: id === "general" ? {} : { section: id }, replace: true });

  if (detail.isError) {
    return (
      <PageBody>
        <QueryError
          error={detail.error}
          onRetry={() => void detail.refetch()}
          notFoundTitle={t("page.notFound")}
          notFoundDescription={t("page.notFoundDescription")}
        />
      </PageBody>
    );
  }
  if (detail.isPending) {
    return (
      <PageBody>
        <Skeleton className="h-64 w-full" />
      </PageBody>
    );
  }
  const a = detail.data;
  if (!a) {
    return (
      <PageBody>
        <EmptyState title={t("page.notFound")} />
      </PageBody>
    );
  }

  const canDelete = can("app.delete") === true;
  const sections: SectionDef[] = [
    { id: "general", labelKey: "nav.general", hintKey: "nav.generalHint", icon: SlidersHorizontal },
    { id: "access", labelKey: "nav.access", hintKey: "nav.accessHint", icon: Shield },
    { id: "limits", labelKey: "nav.limits", hintKey: "nav.limitsHint", icon: Gauge },
    { id: "git", labelKey: "nav.git", hintKey: "nav.gitHint", icon: GitBranch },
    { id: "integrations", labelKey: "nav.integrations", hintKey: "nav.integrationsHint", icon: Globe },
    { id: "advanced", labelKey: "nav.advanced", hintKey: "nav.advancedHint", icon: Wrench },
    ...(canDelete ? [{ id: "danger" as const, labelKey: "nav.danger" as const, hintKey: "nav.dangerHint" as const, icon: TriangleAlert }] : []),
  ];

  return (
    <PageBody className="gap-6">
      <PageHeader
        icon={Settings}
        entity="settings"
        title={t("page.title")}
        description={t("page.description", { name: a.name ?? a.slug, environment: a.environment })}
        actions={<StatusPill status={a.status} />}
      />
      <div className="flex flex-col gap-6 md:flex-row md:gap-10">
        <nav aria-label={t("nav.label")} className="relative -mx-4 md:sticky md:top-16 md:mx-0 md:w-48 md:shrink-0 md:self-start">
          <ul ref={listRef} className="flex gap-1 overflow-x-auto px-4 pr-10 md:flex-col md:overflow-visible md:p-0 [scrollbar-width:none]">
            {sections.map((s) => {
              const current = s.id === section;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-current={current ? "page" : undefined}
                    onClick={() => setSection(s.id)}
                    className={cn(
                      "flex h-11 w-full items-center gap-2 whitespace-nowrap md:h-8 rounded-md px-2.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                      current
                        ? "bg-active font-medium text-text"
                        : s.id === "danger"
                          ? "text-danger-text hover:bg-hover"
                          : "text-muted hover:bg-hover hover:text-text",
                    )}
                  >
                    <s.icon className="size-4 shrink-0" aria-hidden="true" />
                    {t(s.labelKey)}
                  </button>
                </li>
              );
            })}
          </ul>
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-bg to-transparent md:hidden" />
        </nav>

        <div
          className="flex min-w-0 flex-1 flex-col gap-6"
          onInput={() => setDirty(true)}
          onChange={() => setDirty(true)}
          onSubmitCapture={() => {
            submitted.current = true;
          }}
        >
          <WriteAccess.Provider value={can("app.update") === true}>
            {section === "general" ? (
              <>
                <InstancesNotice />
                <IngressSection org={org} app={a} />
                <EgressSection org={org} app={a} />
              </>
            ) : null}
            {section === "access" ? (
              <>
                <SectionTitle section={sections.find((s) => s.id === "access")!} />
                <AccessSection org={org} app={a} />
                <CallersSection org={org} app={a} />
              </>
            ) : null}
            {section === "limits" ? (
              <>
                <SectionTitle section={sections.find((s) => s.id === "limits")!} />
                <LimitsSection org={org} app={a} />
              </>
            ) : null}
          </WriteAccess.Provider>
          {section === "git" ? (
            <>
              <SectionTitle section={sections.find((s) => s.id === "git")!} />
              <GitSettings org={org} app={app} />
            </>
          ) : null}
          {section === "integrations" ? (
            <>
              <SectionTitle section={sections.find((s) => s.id === "integrations")!} />
              <SectionCard title={t("integrations.domains")} description={t("integrations.domainsHint")}>
                <DomainsPanel org={org} app={app} canWrite={can("domains.manage") === true} />
              </SectionCard>
              <DataEventsCard org={org} app={app} />
            </>
          ) : null}
          {section === "advanced" ? (
            <>
              <SectionTitle section={sections.find((s) => s.id === "advanced")!} />
              <SettingsRows>
                <AdvancedRow label={t("advanced.slug")} hint={t("advanced.slugHint")}>
                  <code className="rounded-md bg-panel-2 px-1.5 py-0.5 text-[13px]">{a.slug}</code>
                  <CopyButton text={a.slug} label={t("advanced.copySlug")} />
                </AdvancedRow>
                <AdvancedRow label={t("advanced.liveUrl")}>
                  <code className="truncate rounded-md bg-panel-2 px-1.5 py-0.5 text-[13px]">{a.url}</code>
                  <CopyButton text={a.url} label={t("common:copyUrl")} />
                </AdvancedRow>
                <AdvancedRow label={t("advanced.runtime")}>
                  <span className="text-sm">
                    {a.profile ? t("advanced.runtimeProfile", { runtime: a.runtime, profile: a.profile }) : a.runtime}
                  </span>
                </AdvancedRow>
                <AdvancedRow label={t("advanced.envSecrets")} hint={t("advanced.envSecretsHint")}>
                  <Button asChild variant="secondary" size="sm">
                    <Link to="/$org/apps/$app/env" params={{ org, app }}>
                      {t("advanced.openEnvSecrets")}
                    </Link>
                  </Button>
                </AdvancedRow>
              </SettingsRows>
              {can("app.data.export") === true ? <BundleSection org={org} app={app} project={a.project} environment={a.environment} /> : null}
            </>
          ) : null}
          {section === "danger" && !canDelete ? (
            <div role="note" className="flex flex-col items-start gap-3 rounded-lg border border-line bg-panel p-4 text-sm">
              <p className="text-muted">{t("dangerRestricted")}</p>
              <Button type="button" variant="secondary" size="sm" onClick={() => setSection("general")}>
                {t("backToGeneral")}
              </Button>
            </div>
          ) : null}
          {section === "danger" && canDelete ? (
            <>
              <SectionTitle section={sections.find((s) => s.id === "danger")!} danger />
              <DangerZone org={org} app={a} onDeleted={() => void navigate({ to: "/$org", params: { org } })} />
            </>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") blocker.reset();
        }}
        title={t("leave.title")}
        description={<p>{t("leave.description")}</p>}
        confirmLabel={t("leave.confirm")}
        onConfirm={() => {
          if (blocker.status !== "blocked") return;
          setDirty(false);
          blocker.proceed();
        }}
      />
    </PageBody>
  );
}

function SectionTitle({ section, danger = false }: { section: SectionDef; danger?: boolean }) {
  const { t } = useTranslation("app-settings");
  return (
    <div>
      <h2 className={cn("text-[15px] font-semibold", danger ? "text-danger-text" : "text-text")}>{t(section.labelKey)}</h2>
      <p className="text-[13px] text-muted">{t(section.hintKey)}</p>
    </div>
  );
}
