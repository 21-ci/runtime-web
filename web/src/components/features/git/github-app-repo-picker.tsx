import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";

export type GithubInstallation = { id: string; account: string };
export type GithubRepo = { full_name: string; default_branch: string; private: boolean };
export type GithubAppSelection = { installation_id: string; repo: string; branch: string };

const base = (org: string) => `/orgs/${encodeURIComponent(org)}/github/installations`;

// GithubAppRepoPicker walks installation -> repository -> branch. The branch starts as the repository's
// default and stays editable; the parent gets a selection only once all three are filled.
export function GithubAppRepoPicker({ org, onChange }: { org: string; onChange: (s: GithubAppSelection | null) => void }) {
  const { t } = useTranslation("git");
  const [installation, setInstallation] = useState("");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");

  const installs = useQuery({ queryKey: ["github-installations", org], queryFn: () => api.get<{ items: GithubInstallation[] }>(base(org)) });
  const repos = useQuery({
    queryKey: ["github-repos", org, installation],
    queryFn: () => api.get<{ items: GithubRepo[] }>(`${base(org)}/${encodeURIComponent(installation)}/repos`),
    enabled: installation !== "",
  });

  useEffect(() => {
    onChange(installation && repo && branch.trim() ? { installation_id: installation, repo, branch: branch.trim() } : null);
  }, [installation, repo, branch, onChange]);

  if (installs.isPending) return <Skeleton className="h-10 w-full" />;
  if (installs.isError) return <p className="text-sm text-danger" role="alert">{t("githubApp.loadFailed")}</p>;
  if (installs.data.items.length === 0) return <p className="text-sm text-muted">{t("githubApp.noInstallations")}</p>;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="gha-install">{t("githubApp.installation")}</Label>
        <Select value={installation} onValueChange={(v) => { setInstallation(v); setRepo(""); setBranch(""); }}>
          <SelectTrigger id="gha-install"><SelectValue placeholder={t("githubApp.pickInstallation")} /></SelectTrigger>
          <SelectContent>
            {installs.data.items.map((i) => <SelectItem key={i.id} value={i.id}>{i.account || i.id}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {installation !== "" && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="gha-repo">{t("githubApp.repository")}</Label>
          {repos.isPending ? (
            <Skeleton className="h-10 w-full" />
          ) : repos.isError ? (
            <p className="text-sm text-danger" role="alert">{t("githubApp.loadFailed")}</p>
          ) : (
            <Select
              value={repo}
              onValueChange={(v) => {
                setRepo(v);
                setBranch(repos.data.items.find((r) => r.full_name === v)?.default_branch ?? "");
              }}
            >
              <SelectTrigger id="gha-repo"><SelectValue placeholder={t("githubApp.pickRepository")} /></SelectTrigger>
              <SelectContent>
                {repos.data.items.map((r) => (
                  <SelectItem key={r.full_name} value={r.full_name}>{r.full_name}{r.private ? ` · ${t("githubApp.private")}` : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}
      {repo !== "" && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="gha-branch">{t("branch")}</Label>
          <Input id="gha-branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
        </div>
      )}
    </div>
  );
}
