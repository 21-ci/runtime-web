// How a run reads on screen. Everything is derived from events the server actually sent: a phase
// nothing was received for is reported as not reached, never as done.

import { AlertTriangle, Bot, CircleCheck, CircleX, FileDiff, Hammer, HeartPulse, MessageSquare, Play, Rocket, Search, type LucideIcon } from "lucide-react";

import type { BadgeProps } from "@/components/ui/badge";
import type { Hue } from "@/components/ui/icon-tile";
import { runIsOpen, type AgentEvent, type AgentRun, type RunActorType } from "@/lib/agent-api";

export type Phase = "intent" | "proposal" | "approval" | "execution" | "build" | "activation" | "health";
export type PhaseState = "done" | "active" | "failed" | "skipped" | "absent";

export const PHASES: readonly Phase[] = ["intent", "proposal", "approval", "execution", "build", "activation", "health"];

export type PhaseNote = "auto" | "rejected" | "readOnly" | "waiting" | "interrupted" | "someFailed" | "denied" | "notYet" | "notActivated" | "errors" | "unknown";

export interface PhaseView {
  phase: Phase;
  state: PhaseState;
  /** Why the phase is in this state: a key under `runs.phaseNote`. */
  note?: PhaseNote;
}

const view = (phase: Phase, state: PhaseState, note?: PhaseNote): PhaseView => (note ? { phase, state, note } : { phase, state });

export function phasesOf(run: AgentRunLike, events: readonly AgentEvent[]): PhaseView[] {
  const of = (kind: AgentEvent["kind"]) => events.filter((e) => e.kind === kind);
  const decision = of("decision");
  const execution = of("execution");
  const build = of("build").at(-1);
  const activation = of("activation").at(-1);
  const health = of("health").at(-1);
  const proposed = of("proposed").length > 0;
  const automatic = decision.some((e) => e.actor.type === "system");
  const approved = decision.filter((e) => e.status === "ok").length;
  const refused = decision.filter((e) => e.status === "rejected").length;
  const ran = execution.filter((e) => e.status === "ok").length;
  const broke = execution.filter((e) => e.status === "failed" || e.status === "denied").length;
  const cut = execution.some((e) => e.status === "interrupted") || run.outcome === "interrupted";
  const owes = run.counts.pending > 0;
  const deploy = run.deploy;
  const none = automatic ? "auto" : refused > 0 ? "rejected" : "readOnly";
  const buildFailed = build?.status === "failed";

  return [
    view("intent", of("intent").length > 0 ? "done" : "active"),
    view("proposal", proposed ? "done" : "skipped", automatic ? "auto" : "readOnly"),
    owes
      ? view("approval", "active", "waiting")
      : approved > 0
        ? view("approval", "done")
        : refused > 0
          ? view("approval", "failed", "rejected")
          : view("approval", "skipped", none),
    ran > 0 && broke === 0 && !cut
      ? view("execution", "done")
      : cut
        ? view("execution", "failed", "interrupted")
        : ran > 0
          ? view("execution", "failed", "someFailed")
          : broke > 0
            ? view("execution", "failed", execution.some((e) => e.status === "denied") ? "denied" : undefined)
            : approved > 0 && run.status !== "finished"
              ? view("execution", "active")
              : view("execution", "skipped", none),
    build
      ? view("build", build.status === "ok" ? "done" : buildFailed ? "failed" : "active")
      : deploy && !deploy.done
        ? view("build", "active", "notYet")
        : view("build", "absent"),
    activation
      ? view("activation", "done")
      : buildFailed || !deploy
        ? view("activation", "absent")
        : deploy.live
          ? view("activation", "done")
          : deploy.done
            ? view("activation", "skipped", "notActivated")
            : view("activation", "active", "waiting"),
    health
      ? health.status === "ok"
        ? view("health", "done")
        : view("health", health.status === "errors" ? "failed" : "skipped", (health.status === "errors" ? "errors" : "unknown") as PhaseNote)
      : !deploy?.live
        ? view("health", "absent")
        : deploy.done
          ? view("health", "skipped", "unknown")
          : view("health", "active", "waiting"),
  ];
}

interface AgentRunLike {
  status: string;
  outcome: string | null;
  counts: { pending: number };
  deploy: { live: boolean; done: boolean } | null;
}

export type NextAction = "approve" | "wait" | "none";

/** What the viewer has to do, if anything. */
export function nextActionOf(run: AgentRun): NextAction {
  if (run.counts.pending > 0) return "approve";
  return runIsOpen(run) ? "wait" : "none";
}

export type BadgeVariant = NonNullable<BadgeProps["variant"]>;

export type RunBadgeKey = "running" | "waiting" | "applied" | "partial" | "failed" | "stopped" | "denied" | "interrupted" | "rejected" | "answered";

export interface RunBadge {
  key: RunBadgeKey;
  variant: BadgeVariant;
}

export function runBadge(run: { status: string; outcome: string | null; error: string | null }): RunBadge {
  if (run.status === "running") return { key: "running", variant: "info" };
  if (run.status === "waiting") return { key: "waiting", variant: "warning" };
  switch (run.outcome) {
    case "applied":
      return { key: "applied", variant: "success" };
    case "partial":
      return { key: "partial", variant: "warning" };
    case "failed":
      return { key: run.error ? "stopped" : "failed", variant: "danger" };
    case "denied":
    case "interrupted":
      return { key: run.outcome, variant: "danger" };
    case "rejected":
      return { key: "rejected", variant: "default" };
    default:
      return { key: "answered", variant: "default" };
  }
}

export interface EventStyle {
  icon: LucideIcon;
  hue: Hue;
}

export function eventStyle(e: Pick<AgentEvent, "kind" | "status">): EventStyle {
  const tone = (ok: Hue, wait: Hue): Hue => (e.status === "ok" ? ok : e.status === "pending" ? wait : "red");
  switch (e.kind) {
    case "intent":
      return { icon: MessageSquare, hue: "orange" };
    case "message":
      return { icon: Bot, hue: "purple" };
    case "tool":
      return { icon: Search, hue: e.status === "ok" ? "gray" : "red" };
    case "proposed":
      return { icon: FileDiff, hue: "yellow" };
    case "decision":
      return { icon: e.status === "ok" ? CircleCheck : CircleX, hue: e.status === "ok" ? "green" : "red" };
    case "execution":
      return { icon: Play, hue: e.status === "denied" || e.status === "interrupted" ? "gray" : tone("green", "gray") };
    case "build":
      return { icon: Hammer, hue: tone("green", "yellow") };
    case "activation":
      return { icon: Rocket, hue: tone("blue", "gray") };
    case "health":
      return { icon: HeartPulse, hue: e.status === "ok" ? "green" : e.status === "errors" ? "red" : "gray" };
    default:
      return { icon: AlertTriangle, hue: "red" };
  }
}

/** Proposals that still wait for a decision: one with no decision or outcome recorded after it. */
export function pendingProposals(events: readonly AgentEvent[]): AgentEvent[] {
  const closed = new Set(
    events.filter((e) => (e.kind === "decision" || e.kind === "execution") && e.action_id !== null).map((e) => e.action_id),
  );
  return events.filter((e) => e.kind === "proposed" && e.action_id !== null && !closed.has(e.action_id));
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const eventData = (e: Pick<AgentEvent, "data">): Record<string, unknown> => asRecord(e.data);
export const show = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "");

/** Arguments as one row each: a key and a value, never a JSON blob. */
export const argRows = (args: unknown): { label: string; value: string }[] =>
  Object.entries(asRecord(args))
    .slice(0, 12)
    .map(([label, v]) => ({ label, value: show(v) }));

export const actorLabelKey = (type: RunActorType) => `runs.actor.${type}` as const;

/** Tools with a stated consequence; the rest read the default line. */
export const CONSEQUENTIAL = [
  "create_app", "update_app", "delete_app", "set_env_vars", "trigger_deploy", "create_project", "update_project",
  "delete_project", "add_domain", "remove_domain", "link_git", "update_git_link", "unlink_git",
] as const;

