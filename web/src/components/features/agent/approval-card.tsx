import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { apiErrorMessage, useActionDiff, useDecideAction, type ActionDecision, type ActionResponse } from "@/lib/agent-api";

import { CONSEQUENTIAL } from "./run-labels";

type Props = {
  org: string;
  actionId: string;
  tool: string;
  summary: string;
  onResolved: (res: ActionResponse) => void;
};

const isKnown = (tool: string): tool is (typeof CONSEQUENTIAL)[number] => (CONSEQUENTIAL as readonly string[]).includes(tool);

const show = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v) ?? "");

// ApprovalCard shows one proposal before it runs: what it changes, what it will do, and as whom. The
// card stays put on a transport error so the decision can be retried.
export function ApprovalCard({ org, actionId, tool, summary, onResolved }: Props) {
  const { t } = useTranslation(["agent", "common"]);
  const decide = useDecideAction(org);
  const diff = useActionDiff(org, actionId);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const stale = diff.data?.stale === true;
  const settled = diff.data !== undefined && diff.data.status !== "pending";
  // Approve needs a successfully loaded, current, still-pending preview; a failed or settled one never qualifies.
  const canApprove = diff.isSuccess && !stale && !settled;
  const target = diff.data?.base?.key.split(":")[1] ?? "";

  const sending = decide.isPending ? decide.variables?.decision : undefined;

  function run(decision: ActionDecision) {
    setError(null);
    decide.mutate(
      { id: actionId, decision },
      {
        onSuccess: onResolved,
        onError: (err) => setError(err instanceof ApiError && err.code === "action_decided" ? t("runs.decided") : apiErrorMessage(err, t("genericError"))),
      },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line-strong bg-surface-2 p-4 shadow-card">
      <div className="flex flex-col gap-1">
        <span className="font-mono text-xs text-muted">{tool}</span>
        <p className="text-sm font-medium text-text">{summary}</p>
        <p className="text-[13px] text-muted">{t("runs.scope")}</p>
        <p className="text-[13px] text-text">{t(isKnown(tool) ? `runs.consequence.${tool}` : "runs.consequence.default")}</p>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-[13px] font-medium text-text">{t("runs.change.title")}</p>
        {diff.isPending && !diff.data ? <p className="text-[13px] text-muted">{t("runs.change.loading")}</p> : null}
        {diff.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-[13px] text-danger-text">{t("runs.change.error")}</p>
            <Button type="button" variant="ghost" size="sm" disabled={diff.isFetching} onClick={() => void diff.refetch()}>
              {t("runs.change.retry")}
            </Button>
          </div>
        ) : null}
        {settled ? <p className="text-[13px] text-muted">{t("runs.decided")}</p> : null}
        {diff.data?.changes.length === 0 ? <p className="text-[13px] text-muted">{t("runs.change.none")}</p> : null}
        {diff.data?.changes.length ? (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-start text-muted">
                <th scope="col" className="pb-1 font-medium">{t("runs.change.path")}</th>
                <th scope="col" className="pb-1 font-medium">{t("runs.change.before")}</th>
                <th scope="col" className="pb-1 font-medium">{t("runs.change.after")}</th>
              </tr>
            </thead>
            <tbody>
              {diff.data.changes.map((ch) => (
                <tr key={ch.path} className="align-top">
                  <td className="break-words pe-3 pb-1 font-mono text-text">{ch.path === "*" ? target : ch.path}</td>
                  <td className="break-words pe-3 pb-1 text-text">{show(ch.before) || t("na", { ns: "common" })}</td>
                  <td className="break-words pb-1 text-text">
                    {ch.secret && !revealed && typeof ch.after === "string" && ch.after !== "***" ? "••••••••" : show(ch.after)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {diff.data?.changes.some((ch) => ch.secret) ? (
          <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setRevealed(!revealed)} aria-pressed={revealed}>
            {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            {revealed ? t("runs.change.hideValue") : t("runs.change.showValue")}
          </Button>
        ) : null}
        {stale ? (
          <p role="alert" className="text-[13px] text-danger-text">
            {t("runs.change.stale", { type: t(diff.data?.base?.key.startsWith("project:") ? "runs.resource.project" : "runs.resource.app") })}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={decide.isPending || settled} onClick={() => run("reject")}>
          {sending === "reject" ? <Loader2 aria-hidden className="animate-spin" /> : null}
          {sending === "reject" ? t("action.rejecting") : t("action.reject")}
        </Button>
        <Button type="button" variant="default" size="sm" disabled={decide.isPending || !canApprove} onClick={() => run("approve")}>
          {sending === "approve" ? <Loader2 aria-hidden className="animate-spin" /> : null}
          {sending === "approve" ? t("action.approving") : t("action.approve")}
        </Button>
      </div>
    </div>
  );
}
