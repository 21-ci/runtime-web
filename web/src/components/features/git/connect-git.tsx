import { Link } from "@tanstack/react-router";
import { GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

import { useGit } from "./use-git";

// ConnectGit is the empty state shown when an app has no Git link yet; it deep-links to the Git settings section.
export function ConnectGit({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("git");
  return (
    <EmptyState
      icon={GitBranch}
      title={t("connect.title")}
      description={t("connect.description")}
      action={
        <Button asChild>
          <Link to="/$org/apps/$app/settings" params={{ org, app }} search={{ section: "git" }}>
            {t("connect.action")}
          </Link>
        </Button>
      }
    />
  );
}

// useNoGitLink: true only once the Git view loaded and holds no link (a failed or forbidden read shows nothing).
export function useNoGitLink(org: string, app: string): boolean {
  const git = useGit(org, app, true);
  return git.data !== undefined && git.data.link === null;
}
