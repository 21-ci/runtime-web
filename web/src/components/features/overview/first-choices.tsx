import { Link } from "@tanstack/react-router";
import { Code2, GitBranch, Upload, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

const CARD = "flex min-w-0 flex-col gap-1 rounded-md border border-line bg-surface p-3 hover:border-line-strong";

// FirstChoices is the empty-org guide: three ways to a first app, none of which needs an AI provider.
// All go through the create flow, where the source kind is picked; the editor opens after creation.
export function FirstChoices({ org }: { org: string }) {
  const { t } = useTranslation("overview");
  const choices: { key: "git" | "upload" | "code"; Icon: LucideIcon }[] = [
    { key: "git", Icon: GitBranch },
    { key: "upload", Icon: Upload },
    { key: "code", Icon: Code2 },
  ];
  return (
    <section aria-label={t("firstChoices.title")} className="flex min-w-0 flex-col gap-2">
      <div>
        <h3 className="text-[15px] font-medium">{t("firstChoices.title")}</h3>
        <p className="text-[13px] text-muted">{t("firstChoices.hint")}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {choices.map(({ key, Icon }) => (
          <Link key={key} to="/$org/apps/new" params={{ org }} className={CARD}>
            <span className="flex items-center gap-2 text-sm font-medium"><Icon className="size-4 text-muted" aria-hidden="true" />{t(`firstChoices.${key}`)}</span>
            <span className="text-xs text-muted">{t(`firstChoices.${key}Hint`)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
