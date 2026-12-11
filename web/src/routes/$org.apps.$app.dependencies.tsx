import { createFileRoute } from "@tanstack/react-router";

import { PageBody } from "@/components/layout/app-shell";

import { DependenciesPage } from "@/components/features/dependencies/dependencies-page";

export const Route = createFileRoute("/$org/apps/$app/dependencies")({
  component: AppDependenciesPage,
});

function AppDependenciesPage() {
  const { org, app } = Route.useParams();
  return (
    <PageBody>
      <DependenciesPage org={org} app={app} />
    </PageBody>
  );
}
