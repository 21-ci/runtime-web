import { createFileRoute } from "@tanstack/react-router";
import { Network } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ClusterSection } from "@/components/features/admin/cluster/cluster-section";
import { IngressPanel } from "@/components/features/admin/cluster/ingress-panel";
import { ClusterPerformance } from "@/components/features/admin/cluster/cluster-performance";
import { PageHeader } from "@/components/ui/page-header";

export const Route = createFileRoute("/admin/cluster")({
  component: AdminClusterPage,
});

// AdminClusterPage is the cluster's own page: start or join one, then its nodes, settings and events.
function AdminClusterPage() {
  const { t } = useTranslation(["shell", "cluster"]);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader icon={Network} entity="admin" title={t("cluster:title")} description={t("cluster:description")} />
      <ClusterSection />
      <IngressPanel />
      <ClusterPerformance />
    </div>
  );
}
