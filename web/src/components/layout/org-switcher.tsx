import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Building2, Check, ChevronsUpDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ROLE_KEY } from "@/components/features/members/roles";
import { IconTile, hueFor } from "@/components/ui/icon-tile";
import { useOrgs } from "@/hooks/orgs";
import { cn } from "@/lib/utils";

// OrgAvatar is a coloured icon tile; the hue is stable per name.
export function OrgAvatar({ name, className, solid = false, size = "xs" }: { name: string; className?: string; solid?: boolean; size?: "xs" | "sm" | "md" }) {
  return <IconTile icon={Building2} hue={hueFor(name)} size={size} solid={solid} className={cn("rounded-md", className)} />;
}

// OrgSwitcher sits at the top of the sidebar and changes the scope of the console. Switching
// drops every cached query first, so no data from the previous org can render under the new scope.
// In the rail it is the org's tile alone.
export function OrgSwitcher({ org, rail = false }: { org: string; rail?: boolean }) {
  const orgs = useOrgs();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation(["shell", "members"]);
  const current = orgs.data?.find((o) => o.slug === org);
  const name = current?.name ?? org;

  function switchTo(slug: string) {
    if (slug === org) return;
    qc.clear();
    void navigate({ to: "/$org", params: { org: slug } }).then(() => {
      // Anything the old scope refetched while the route changed is dropped too.
      qc.removeQueries({ predicate: (q) => q.queryKey.includes(org) });
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("orgSwitcher.switch")}
        title={rail ? name : undefined}
        className={cn(
          "shrink-0 cursor-pointer rounded-md text-text outline-none transition-colors duration-[120ms] hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus data-[state=open]:bg-hover",
          rail ? "grid size-9 place-items-center" : "flex h-10 min-w-0 flex-1 items-center gap-2 px-2",
        )}
      >
        <OrgAvatar name={name} solid size="sm" />
        {rail ? null : (
          <>
            <span className="grid min-w-0 flex-1 text-start leading-tight">
              <span className="truncate text-sm font-medium">{name}</span>
              {current?.role ? <span className="truncate text-[12px] text-muted">{t(ROLE_KEY[current.role])}</span> : null}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={rail ? "right" : "bottom"} sideOffset={4} className="w-[240px]">
        <DropdownMenuLabel>{t("orgSwitcher.organizations")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {(orgs.data ?? []).map((o) => (
          <DropdownMenuItem key={o.slug} onSelect={() => switchTo(o.slug)} className="justify-between">
            <span className="flex min-w-0 items-center gap-2">
              <OrgAvatar name={o.name} solid />
              <span className="grid min-w-0 leading-tight">
                <span className="truncate">{o.name}</span>
                {o.role ? <span className="truncate text-[12px] text-muted">{t(ROLE_KEY[o.role])}</span> : null}
              </span>
            </span>
            {o.slug === org ? <Check aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
