import { useTranslation } from "react-i18next";

import { QueryError } from "@/components/features/empty/query-error";
import { NetworkPolicyForm } from "@/components/features/network/network-policy-form";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrgNetworkPlan, useUpdateOrgNetworkPlan, type AdminOrg } from "./admin-api";

export function OrgNetworkDialog({ org, onClose }: { org: AdminOrg; onClose: () => void }) {
  const { t } = useTranslation("network");
  const plan = useOrgNetworkPlan(org.slug);
  const update = useUpdateOrgNetworkPlan(org.slug);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{org.name}: {t("title")}</DialogTitle>
          <DialogDescription>{t("tenantDescription")}</DialogDescription>
        </DialogHeader>
        {plan.isPending ? <Skeleton className="h-40" /> : plan.isError ? (
          <QueryError error={plan.error} onRetry={() => void plan.refetch()} notFoundTitle={t("unavailable")} />
        ) : (
          <NetworkPolicyForm key={JSON.stringify(plan.data)} id="org-tcp" configured={plan.data.egress_tcp_ports}
            canEdit pending={update.isPending} onSave={(ports) => update.mutateAsync(ports)} />
        )}
      </DialogContent>
    </Dialog>
  );
}
