import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { pickOrg, readLastOrg } from "@/components/layout/last-org";
import { useOrgs } from "@/hooks/orgs";

// AdminLayout renders the Instance area (instance admins only) in the console shell with the Instance
// tabs. The pages sit outside an org, so ⌘K and the way back keep the org the user last opened.
export function AdminLayout({ children }: { children: ReactNode }) {
  const orgs = useOrgs();
  return <AppShell org={pickOrg(orgs.data, readLastOrg())}>{children}</AppShell>;
}
