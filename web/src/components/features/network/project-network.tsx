import { useTranslation } from "react-i18next";

import { SectionCard } from "@/components/ui/section-card";
import { useCan } from "@/hooks/authz";
import { useUpdateProjectNetwork, type Project } from "@/hooks/orgs";
import { NetworkPolicyForm } from "./network-policy-form";

export function ProjectNetwork({ org, project }: { org: string; project: Project }) {
  const { t } = useTranslation("network");
  const can = useCan(org);
  const update = useUpdateProjectNetwork(org, project.slug);
  return (
    <SectionCard title={t("title")} description={t("projectDescription")}>
      <NetworkPolicyForm key={JSON.stringify(project.egress)} id="project-tcp" configured={project.egress?.tcp_ports ?? null}
        effective={project.effective_tcp_ports ?? null} canEdit={can("org.update") === true}
        pending={update.isPending} onSave={(ports) => update.mutateAsync(ports === null ? null : { tcp_ports: ports })} />
    </SectionCard>
  );
}
