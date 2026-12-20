// RunTimeline is the one history view (guidelines rule 9) over a run's events. Watch mode shows only the
// steps that matter to an outcome; Details adds the agent's prose and its lookups.

import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { Badge } from "@/components/ui/badge";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import type { AgentEvent, AgentRun } from "@/lib/agent-api";

import { argRows, actorLabelKey, eventData, eventStyle, phasesOf } from "./run-labels";

const WATCH: readonly AgentEvent["kind"][] = ["intent", "proposed", "decision", "execution", "build", "activation", "health", "error"];
type Say = TFunction<"agent">;

export function timelineItems(events: readonly AgentEvent[], mode: "watch" | "details", t: Say): TimelineItem[] {
  return events
    .filter((e) => mode === "details" || WATCH.includes(e.kind))
    .map((e) => {
      const data = eventData(e);
      const target = e.resource ? `${e.resource.type} ${e.resource.id}` : "";
      const state = e.kind === "intent" ? "" : ` · ${t(`runs.eventStatus.${e.status}`)}`;
      return {
        id: e.id,
        ...eventStyle(e),
        at: e.ts,
        title: `${e.summary || t(`runs.event.${e.kind}`)}${state}`,
        actor: e.actor.type === "human" ? e.actor.name || t(actorLabelKey("human")) : t(actorLabelKey(e.actor.type)),
        rows: [
          ...(e.tool && e.kind !== "message" ? [{ label: t("runs.rows.tool"), value: e.tool }] : []),
          ...(target ? [{ label: t("runs.rows.target"), value: target }] : []),
          ...(e.version !== null ? [{ label: t("runs.rows.version"), value: String(e.version) }] : []),
          ...argRows(data.args),
          ...(typeof data.error === "string" && data.error ? [{ label: t("runs.rows.error"), value: data.error }] : []),
          ...(e.kind === "health"
            ? [
                { label: t("runs.rows.requests"), value: String(data.requests ?? 0) },
                { label: t("runs.rows.errors"), value: String(data.errors ?? 0) },
                { label: t("runs.rows.window"), value: t("runs.rows.fiveMinutes") },
              ]
            : []),
          ...(e.kind === "build" && typeof data.reason === "string" ? [{ label: t("runs.rows.reason"), value: data.reason }] : []),
        ],
      };
    });
}

const STATE_VARIANT = { done: "success", active: "warning", failed: "danger", skipped: "outline", absent: "outline" } as const;

/** The steps of a run, each marked only by what was received. */
export function PhaseBar({ run, events }: { run: AgentRun; events: readonly AgentEvent[] }) {
  const { t } = useTranslation("agent");
  return (
    <ol className="flex flex-wrap gap-2" aria-label={t("runs.phasesLabel")}>
      {phasesOf(run, events).map((p) => (
        <li key={p.phase}>
          <Badge variant={STATE_VARIANT[p.state]} className={p.state === "absent" ? "opacity-60" : undefined}>
            {t(`runs.phase.${p.phase}`)}: {p.note ? t(`runs.phaseNote.${p.note}`) : t(`runs.phaseState.${p.state}`)}
          </Badge>
        </li>
      ))}
    </ol>
  );
}

export function RunTimeline({ events, mode, now }: { events: readonly AgentEvent[]; mode: "watch" | "details"; now?: number }) {
  const { t } = useTranslation("agent");
  return <Timeline items={timelineItems(events, mode, t)} now={now} />;
}
