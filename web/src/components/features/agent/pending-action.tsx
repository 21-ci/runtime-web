import type { ActionResponse, PendingAction } from "@/lib/agent-api";

import { ApprovalCard } from "./approval-card";

// PendingActionCard is one tool call the agent proposed, waiting for an admin's decision.
export function PendingActionCard({
  org,
  action,
  onResolved,
}: {
  org: string;
  action: PendingAction;
  onResolved: (action: PendingAction, res: ActionResponse) => void;
}) {
  return <ApprovalCard org={org} actionId={action.id} tool={action.tool} summary={action.summary} onResolved={(res) => onResolved(action, res)} />;
}
