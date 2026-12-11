import { Link } from "@tanstack/react-router";
import { FolderPlus, KeyRound, Plus, ScrollText, UserPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useRecentActivity } from "@/components/features/audit/hooks";
import { CreateProjectDialog } from "@/components/features/org/create-project-dialog";
import { QuotaBar } from "@/components/features/org/quota-bar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionCard, SMALL_CONTROL } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import { useMembers } from "@/components/features/members/hooks";
import { useApps, useProjects } from "@/hooks/orgs";
import type { OrgRole } from "@/lib/types";

import { ProjectsGrid } from "./projects-grid";

const OVERVIEW_ACTIVITY = 5;

/** An audit action in words: "app.create" reads "App create". */
export function actionWords(action: string): string {
  const words = action.replace(/[._]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function QuickActions({ org, isAdmin, onNewProject }: { org: string; isAdmin: boolean; onNewProject: () => void }) {
  const { t } = useTranslation("overview");
  return (
    <section aria-label={t("quick.label")} className="flex flex-wrap items-center gap-2">
      <Button asChild>
        <Link to="/$org/apps/new" params={{ org }}>
          <Plus aria-hidden="true" /> {t("quick.newApp")}
        </Link>
      </Button>
      {isAdmin ? (
        <Button variant="secondary" onClick={onNewProject}>
          <FolderPlus aria-hidden="true" /> {t("quick.newProject")}
        </Button>
      ) : null}
      <Button asChild variant="secondary">
        <Link to="/$org/settings/members" params={{ org }}>
          <UserPlus aria-hidden="true" /> {t("quick.inviteMember")}
        </Link>
      </Button>
      <Button asChild variant="secondary">
        <Link to="/$org/settings/tokens" params={{ org }}>
          <KeyRound aria-hidden="true" /> {t("quick.createToken")}
        </Link>
      </Button>
    </section>
  );
}

function ActivityCard({ org, canSee }: { org: string; canSee: boolean }) {
  const { t } = useTranslation(["overview", "common"]);
  const activity = useRecentActivity(org, canSee, OVERVIEW_ACTIVITY);
  const apps = useApps(org);
  const projects = useProjects(org);
  const members = useMembers(org, canSee);
  const targetName = (target: string): string => {
    const app = apps.data?.find((a) => `${a.project}/${a.slug}` === target || a.slug === target);
    if (app) return app.name ?? app.slug;
    const project = projects.data?.find((p) => p.slug === target);
    if (project) return project.name;
    const member = members.data?.find((m) => m.user.id === target);
    if (member) return member.user.name ?? member.user.email ?? target;
    return target;
  };
  const items: TimelineItem[] = (activity.data ?? []).map((e) => ({
    id: e.id,
    icon: ScrollText,
    title: (
      <>
        {actionWords(e.action)} <span className="break-all text-[13px] text-muted">{targetName(e.target)}</span>
      </>
    ),
    actor: e.actor.name ?? e.actor.email ?? t("activity.system"),
    at: e.at,
  }));
  return (
    <SectionCard
      className="h-full"
      title={t("activity.title")}
      actions={
        canSee ? (
          <Link to="/$org/settings/audit" params={{ org }} className={SMALL_CONTROL}>
            {t("common:viewAll")}
          </Link>
        ) : null
      }
    >
      {!canSee ? (
        <EmptyState variant="permission" title={t("activity.adminsOnly")} />
      ) : activity.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
        </div>
      ) : activity.isError ? (
        <EmptyState variant="error" title={t("activity.error")} onRetry={() => void activity.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState bare entity="audit" icon={ScrollText} title={t("activity.emptyTitle")} description={t("activity.emptyDescription")} />
      ) : (
        <Timeline items={items} />
      )}
    </SectionCard>
  );
}

// Dashboard is the org overview: one row of quick actions, the apps table, then activity and quota.
export function Dashboard({ org, role }: { org: string; role: OrgRole | null | undefined }) {
  const [createOpen, setCreateOpen] = useState(false);
  const isAdmin = role === "owner" || role === "admin";
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <QuickActions org={org} isAdmin={isAdmin} onNewProject={() => setCreateOpen(true)} />
      <ProjectsGrid org={org} />
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ActivityCard org={org} canSee={isAdmin} />
        <QuotaBar org={org} />
      </div>
      {isAdmin ? <CreateProjectDialog org={org} open={createOpen} onOpenChange={setCreateOpen} /> : null}
    </div>
  );
}
