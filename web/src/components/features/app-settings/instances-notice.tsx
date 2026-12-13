import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { useIsInstanceAdmin } from "@/components/features/admin/gate";
import { buttonVariants } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";

// Instance counts belong to whoever runs the cluster, not to an app's owner, so they live in the admin area.
export function InstancesNotice() {
  const { t } = useTranslation("app-settings");
  const isAdmin = useIsInstanceAdmin();
  if (!isAdmin) return null;
  return (
    <SectionCard title={t("instances.title")} description={t("instances.description")}>
      <div className="px-5 pb-4">
        <Link to="/admin/runtime" className={buttonVariants({ variant: "secondary" })}>
          {t("instances.open")}
        </Link>
      </div>
    </SectionCard>
  );
}
