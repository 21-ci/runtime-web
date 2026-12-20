import { createFileRoute } from "@tanstack/react-router";

import { Dashboard } from "@/components/features/overview/dashboard";
import { useOrgs } from "@/hooks/orgs";

export const Route = createFileRoute("/$org/")({
  component: OrgOverview,
});

function OrgOverview() {
  const { org } = Route.useParams();
  const orgs = useOrgs();
  const current = orgs.data?.find((o) => o.slug === org);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Dashboard org={org} role={current?.role} />
    </div>
  );
}
