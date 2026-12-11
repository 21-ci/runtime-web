import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Building2, Check, ChevronsUpDown, UserRound } from "lucide-react";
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

// OrgAvatar and PersonAvatar are coloured icon tiles; the hue is stable per name.
export function OrgAvatar({ name, className, solid = false }: { name: string; className?: string; solid?: boolean }) {
  return <IconTile icon={Building2} hue={hueFor(name)} size="xs" solid={solid} className={cn("rounded-md", className)} />;
}

export function PersonAvatar({ name, className, solid = false }: { name: string; className?: string; solid?: boolean }) {
  return <IconTile icon={UserRound} hue={hueFor(name)} size="xs" solid={solid} className={cn("rounded-md", className)} />;
}

// OrgSwitcher changes the scope of the console. Switching drops every cached query first, so no
// data from the previous org can render under the new scope.
export function OrgSwitcher({ org }: { org: string }) {
  const orgs = useOrgs();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation(["shell", "members"]);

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
        title={t("orgSwitcher.switch")}
        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none transition-colors duration-[120ms] hover:bg-hover hover:text-text data-[state=open]:bg-hover focus-visible:ring-2 focus-visible:ring-focus max-md:size-11"
      >
        <ChevronsUpDown className="size-3.5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[240px]">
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
