import { createFileRoute } from "@tanstack/react-router";
import { Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useOrgRole } from "@/components/features/members/hooks";
import { BoardPage } from "@/components/features/canvas/board-page";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/$org/board")({ component: PageRoute });

function PageRoute() {
  const { t } = useTranslation(["insights"]);
  const { org } = Route.useParams();
  const { role, isPending } = useOrgRole(org);
  if (isPending) return <Skeleton className="h-64 w-full" />;
  if (!role) return <EmptyState title={t("insights:orgNotFound")} />;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader icon={Workflow} title={t("insights:board.title")} description={t("insights:board.description")} />
      <BoardPage org={org} />
    </div>
  );
}
