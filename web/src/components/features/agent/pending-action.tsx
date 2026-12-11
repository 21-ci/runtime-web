import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  apiErrorMessage,
  useDecideAction,
  type ActionDecision,
  type ActionResponse,
  type PendingAction,
} from "@/lib/agent-api";

// PendingActionCard shows one tool call the agent proposed, waiting for an admin's decision.
// The card stays put on a transport error so the decision can be retried.
export function PendingActionCard({
  org,
  action,
  onResolved,
}: {
  org: string;
  action: PendingAction;
  onResolved: (action: PendingAction, res: ActionResponse) => void;
}) {
  const { t } = useTranslation("agent");
  const decide = useDecideAction(org);
  const [error, setError] = useState<string | null>(null);

  function run(decision: ActionDecision) {
    setError(null);
    decide.mutate(
      { id: action.id, decision },
      {
        onSuccess: (res) => onResolved(action, res),
        onError: (err) => setError(apiErrorMessage(err, t("genericError"))),
      },
    );
  }

  return (
    <div className="rounded-lg border border-line-strong bg-surface-2 p-3 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted">{action.tool}</span>
      </div>
      <p className="mt-1 text-sm text-text">{action.summary}</p>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-muted">{t("action.args")}</summary>
        <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-panel p-2 font-mono text-xs text-text">
          {JSON.stringify(action.args, null, 2)}
        </pre>
      </details>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger-text">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={decide.isPending}
          onClick={() => run("reject")}
        >
          {decide.isPending && decide.variables?.decision === "reject" ? t("action.rejecting") : t("action.reject")}
        </Button>
        <Button type="button" variant="default" size="sm" disabled={decide.isPending} onClick={() => run("approve")}>
          {decide.isPending && decide.variables?.decision === "approve" ? t("action.approving") : t("action.approve")}
        </Button>
      </div>
    </div>
  );
}
