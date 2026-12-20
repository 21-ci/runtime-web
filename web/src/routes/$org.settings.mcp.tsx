import { createFileRoute } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useOrgRole } from "@/components/features/members/hooks";
import { McpPage } from "@/components/features/mcp/mcp-page";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/$org/settings/mcp")({ component: PageRoute });

function PageRoute() {
  const { t } = useTranslation(["insights"]);
  const { org } = Route.useParams();
  const { role, isPending } = useOrgRole(org);
  if (isPending) return <Skeleton className="h-64 w-full" />;
  if (!role) return <EmptyState title={t("insights:orgNotFound")} />;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader icon={Plug} title={t("insights:mcp.title")} description={t("insights:mcp.description")} />
      <McpPage org={org} role={role} />
    </div>
  );
}
