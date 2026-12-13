import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

type EventKey = "security" | "updates" | "load";
type Load = { cpu_pct: number; mem_pct: number; minutes: number; cooldown_minutes: number };
export type TelegramConfig = { has_token: boolean; chat_id: string; events: Record<EventKey, boolean>; load: Load };
type Write = { bot_token?: string; chat_id: string; events: Record<EventKey, boolean>; load: Load };

const KEY = ["admin", "telegram"];
const EVENTS: EventKey[] = ["security", "updates", "load"];
const LOAD_FIELDS: (keyof Load)[] = ["cpu_pct", "mem_pct", "minutes", "cooldown_minutes"];

// TelegramSettings configures the instance's Telegram notifications. The bot token is write-only: the server only
// says whether one is set, and a blank field keeps the stored value.
export function TelegramSettings() {
  const { t } = useTranslation("admin");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<TelegramConfig>("/admin/telegram") });
  const save = useMutation({
    mutationFn: (b: Write) => api.put<TelegramConfig>("/admin/telegram", b),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      toast.success(t("telegram.saved"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => api.post<void>("/admin/telegram/test"),
    onSuccess: () => toast.success(t("telegram.testSent")),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} notFoundTitle={t("telegram.title")} />;
  if (q.isPending) return <Skeleton className="h-48 w-full" />;
  return <Form key={JSON.stringify(q.data)} cfg={q.data} pending={save.isPending} testing={test.isPending} onSave={(b) => save.mutate(b)} onTest={() => test.mutate()} />;
}

function Form({ cfg, pending, testing, onSave, onTest }: { cfg: TelegramConfig; pending: boolean; testing: boolean; onSave: (b: Write) => void; onTest: () => void }) {
  const { t } = useTranslation("admin");
  const [token, setToken] = useState("");
  const [chat, setChat] = useState(cfg.chat_id);
  const [events, setEvents] = useState(cfg.events);
  const [load, setLoad] = useState<Record<keyof Load, string>>({
    cpu_pct: String(cfg.load.cpu_pct),
    mem_pct: String(cfg.load.mem_pct),
    minutes: String(cfg.load.minutes),
    cooldown_minutes: String(cfg.load.cooldown_minutes),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({
      ...(token ? { bot_token: token.trim() } : {}),
      chat_id: chat.trim(),
      events,
      load: {
        cpu_pct: Number(load.cpu_pct),
        mem_pct: Number(load.mem_pct),
        minutes: Number(load.minutes),
        cooldown_minutes: Number(load.cooldown_minutes),
      },
    });
  }

  return (
    <SectionCard title={t("telegram.title")} description={t("telegram.description")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Label htmlFor="tg-token">{t("telegram.botToken")}</Label>
              {cfg.has_token && <Badge variant="success">{t("telegram.set")}</Badge>}
            </div>
            <SecretInput id="tg-token" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={cfg.has_token ? t("telegram.keepHint") : ""} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="tg-chat">{t("telegram.chatId")}</Label>
            <Input id="tg-chat" value={chat} onChange={(e) => setChat(e.target.value)} autoComplete="off" placeholder="-1001234567890" />
          </div>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("telegram.events")}</legend>
          {EVENTS.map((ev) => (
            <label key={ev} className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-1" checked={events[ev]} onChange={(e) => setEvents({ ...events, [ev]: e.target.checked })} />
              <span>
                <span className="font-medium">{t(`telegram.event.${ev}`)}</span>
                <span className="block text-muted-foreground">{t(`telegram.eventHint.${ev}`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">{t("telegram.loadTitle")}</p>
          <div className="grid gap-4 sm:grid-cols-4">
            {LOAD_FIELDS.map((f) => (
              <div key={f} className="flex flex-col gap-1.5">
                <Label htmlFor={`tg-${f}`}>{t(`telegram.load.${f}`)}</Label>
                <Input id={`tg-${f}`} type="number" inputMode="numeric" min={f.endsWith("pct") ? 0 : 1} max={f.endsWith("pct") ? 100 : undefined} value={load[f]} onChange={(e) => setLoad({ ...load, [f]: e.target.value })} />
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t("telegram.loadHint")}</p>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>{t("telegram.save")}</Button>
          <Button type="button" variant="secondary" disabled={testing || !cfg.has_token || !cfg.chat_id} onClick={onTest}>{t("telegram.test")}</Button>
        </div>
      </form>
    </SectionCard>
  );
}
