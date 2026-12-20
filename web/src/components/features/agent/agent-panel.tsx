import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Bot, Boxes, Loader2, MessageSquare, RotateCcw, Send, Settings2, Sparkles, Users, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { IconTile } from "@/components/ui/icon-tile";
import { Textarea } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  apiErrorMessage,
  useAgentChat,
  type ActionResponse,
  type AgentMessage,
  type PendingAction,
} from "@/lib/agent-api";
import type { OrgRole } from "@/lib/types";

import { AgentSettings } from "./agent-settings";
import { PendingActionCard } from "./pending-action";

type View = "chat" | "settings";

// What a first-time user can ask without knowing the agent's tools.
const SUGGESTIONS = [
  { key: "chat.suggestions.listApps", icon: Boxes },
  { key: "chat.suggestions.listMembers", icon: Users },
  { key: "chat.suggestions.askCapabilities", icon: Sparkles },
] as const;

// AgentButton is the trigger for the org agent. Mount it in the top bar; it owns the slide-over.
export function AgentButton({ org, role }: { org: string; role: OrgRole }) {
  const { t } = useTranslation("agent");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Bot aria-hidden="true" />
        {t("button")}
      </Button>
      <AgentPanel org={org} role={role} open={open} onOpenChange={setOpen} />
    </>
  );
}

// AgentPanel is the assistant beside the page: who it is and what it can do, the conversation,
// and one box to type in. Conversation state lives here, so closing the sheet keeps it; only the
// org's admins reach the settings behind the gear.
export function AgentPanel({
  org,
  role,
  open,
  onOpenChange,
  initialPrompt = "",
}: {
  org: string;
  role: OrgRole;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPrompt?: string;
}) {
  const { t } = useTranslation("agent");
  const canConfigure = role === "owner" || role === "admin";
  const [view, setView] = useState<View>("chat");
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [draft, setDraft] = useState(initialPrompt);
  const [chatError, setChatError] = useState<string | null>(null);
  const chat = useAgentChat(org);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages, pending]);

  function send(text = draft) {
    const message = text.trim();
    if (message === "" || chat.isPending) return;
    setChatError(null);
    // The user's words appear at once; the reply replaces the conversation when it arrives.
    setMessages((list) => [...list, { role: "user", content: message }]);
    setDraft("");
    chat.mutate(
      { conversation_id: conversationId, message },
      {
        onSuccess: (res) => {
          setConversationId(res.conversation_id);
          setMessages(res.messages);
          setPending(res.pending);
        },
        onError: (err) => setChatError(apiErrorMessage(err, t("genericError"))),
      },
    );
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    send();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function newConversation() {
    setConversationId(undefined);
    setMessages([]);
    setPending([]);
    setChatError(null);
    inputRef.current?.focus();
  }

  // onResolved drops the card and records the outcome of the approve or reject in the conversation.
  function onResolved(action: PendingAction, res: ActionResponse) {
    setPending((list) => list.filter((a) => a.id !== action.id));
    const label =
      res.status === "done" ? t("action.done") : res.status === "rejected" ? t("action.rejected") : t("action.failed");
    const content =
      res.error ?? (res.status === "done" && res.result !== undefined ? JSON.stringify(res.result, null, 2) : label);
    setMessages((list) => [...list, { role: "tool", tool: action.tool, content }]);
  }

  const empty = messages.length === 0 && pending.length === 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 bg-panel p-0 sm:max-w-md">
        <SheetHeader className="flex-row items-center gap-3 border-b border-line px-4 py-3 pe-10 text-start">
          <IconTile icon={Bot} hue="purple" size="md" />
          <div className="min-w-0 flex-1">
            <SheetTitle className="text-sm font-medium">{t("title")}</SheetTitle>
            <SheetDescription className="text-[13px] leading-snug text-muted">{t("description")}</SheetDescription>
          </div>
          {canConfigure ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={view === "settings" ? t("tabs.chat") : t("tabs.settings")}
              title={view === "settings" ? t("tabs.chat") : t("tabs.settings")}
              aria-pressed={view === "settings"}
              onClick={() => setView(view === "settings" ? "chat" : "settings")}
            >
              {view === "settings" ? <MessageSquare aria-hidden="true" /> : <Settings2 aria-hidden="true" />}
            </Button>
          ) : null}
        </SheetHeader>

        {view === "settings" ? (
          <div className="flex-1 overflow-y-auto p-4">
            <AgentSettings org={org} />
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
              {empty ? (
                <div className="flex flex-col items-center gap-1 py-6 text-center">
                  <IconTile icon={Bot} hue="purple" size="lg" />
                  <p className="mt-3 text-sm font-medium text-text">{t("chat.empty.title")}</p>
                  <p className="text-[13px] text-muted">{t("chat.empty.description")}</p>
                  <ul className="mt-4 w-full overflow-hidden rounded-lg border border-line">
                    {SUGGESTIONS.map((s) => (
                      <li key={s.key} className="border-b border-line last:border-b-0">
                        <button
                          type="button"
                          onClick={() => {
                            send(t(s.key));
                            inputRef.current?.focus();
                          }}
                          className="flex h-10 w-full cursor-pointer items-center gap-2.5 px-3 text-start text-[13px] text-text outline-none transition-colors duration-[120ms] hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
                        >
                          <s.icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                          <span className="min-w-0 truncate">{t(s.key)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {messages.map((m, i) => (
                <MessageRow key={i} message={m} />
              ))}

              {pending.length > 0 ? (
                <section aria-label={t("chat.pendingTitle")} className="ms-6 flex flex-col gap-2">
                  {pending.map((action) => (
                    <PendingActionCard key={action.id} org={org} action={action} onResolved={onResolved} />
                  ))}
                </section>
              ) : null}

              {chat.isPending ? (
                <p role="status" className="flex items-center gap-2 text-[13px] text-muted">
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  {t("chat.sending")}
                </p>
              ) : null}
              <div ref={endRef} />
            </div>

            <form onSubmit={onSubmit} className="shrink-0 border-t border-line p-3">
              <div className="rounded-xl border border-line bg-field transition-colors duration-[120ms] focus-within:border-line-strong focus-within:ring-2 focus-within:ring-focus">
                <Textarea
                  ref={inputRef}
                  aria-label={t("chat.placeholder")}
                  placeholder={t("chat.placeholder")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onKeyDown}
                  rows={3}
                  className="min-h-0 resize-none border-0 bg-transparent px-3 pt-2.5 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                />
                <div className="flex items-center justify-between gap-2 px-2 pb-2">
                  {conversationId ? (
                    <Button type="button" variant="ghost" size="sm" className="-ms-1 text-muted" onClick={newConversation}>
                      <RotateCcw aria-hidden="true" />
                      {t("chat.newConversation")}
                    </Button>
                  ) : (
                    <span />
                  )}
                  <Button
                    type="submit"
                    size="icon"
                    className="rounded-full disabled:opacity-100"
                    disabled={chat.isPending || draft.trim() === ""}
                    aria-label={t("chat.send")}
                  >
                    <Send aria-hidden="true" />
                  </Button>
                </div>
              </div>
              {chatError ? (
                <p role="alert" className="mt-2 flex items-start justify-between gap-3 text-xs text-danger-text">
                  <span className="min-w-0 break-words">{chatError}</span>
                  {canConfigure ? (
                    <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => setView("settings")}>
                      {t("tabs.settings")}
                    </Button>
                  ) : null}
                </p>
              ) : null}
            </form>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

// MessageRow is one turn. The user's words sit on the right; the agent's on the left under its tile.
function MessageRow({ message }: { message: AgentMessage }) {
  const { t } = useTranslation("agent");
  if (message.role === "tool") {
    return (
      <div className="ms-6 rounded-lg border border-line bg-surface px-3 py-2">
        <p className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
          <Wrench aria-hidden="true" className="size-3.5" />
          {t("chat.roles.tool")}
          {message.tool ? <span className="font-mono font-normal">{message.tool}</span> : null}
        </p>
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs text-text">{message.content}</pre>
      </div>
    );
  }
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-sm text-text">{message.content}</p>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5">
      <IconTile icon={Bot} hue="purple" size="xs" className="mt-0.5" />
      <p className="min-w-0 whitespace-pre-wrap text-sm leading-relaxed text-text">{message.content}</p>
    </div>
  );
}
