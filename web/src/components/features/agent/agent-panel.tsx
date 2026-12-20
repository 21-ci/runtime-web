import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Bot, Send } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/input";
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

type Tab = "chat" | "settings";

// AgentButton is the trigger for the org agent. Mount it in the org header; it owns the slide-over.
export function AgentButton({ org, role }: { org: string; role: OrgRole }) {
  const { t } = useTranslation("agent");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Bot />
        {t("button")}
      </Button>
      <AgentPanel org={org} role={role} open={open} onOpenChange={setOpen} />
    </>
  );
}

// AgentPanel is the slide-over chat with the org agent. Conversation state lives here, so closing
// the sheet keeps the conversation; only the org's admins see the settings tab.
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
  const [tab, setTab] = useState<Tab>("chat");
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [draft, setDraft] = useState(initialPrompt);
  const [chatError, setChatError] = useState<string | null>(null);
  const chat = useAgentChat(org);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages, pending]);

  function send() {
    const message = draft.trim();
    if (message === "" || chat.isPending) return;
    setChatError(null);
    chat.mutate(
      { conversation_id: conversationId, message },
      {
        onSuccess: (res) => {
          setDraft("");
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
  }

  // onResolved appends the outcome of an approve/reject as a tool message and drops the card.
  function onResolved(action: PendingAction, res: ActionResponse) {
    setPending((list) => list.filter((a) => a.id !== action.id));
    const label =
      res.status === "done" ? t("action.done") : res.status === "rejected" ? t("action.rejected") : t("action.failed");
    const content =
      res.error ?? (res.status === "done" && res.result !== undefined ? JSON.stringify(res.result, null, 2) : label);
    setMessages((list) => [...list, { role: "tool", tool: action.tool, content }]);
  }

  const activeTab: Tab = tab === "settings" && !canConfigure ? "chat" : tab;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 bg-panel p-0 sm:max-w-md">
        <SheetHeader className="border-b border-line px-5 py-4">
          <SheetTitle className="text-base">{t("title")}</SheetTitle>
          <SheetDescription className="text-sm text-muted">{t("description")}</SheetDescription>
          <div role="tablist" className="mt-3 flex gap-1">
            <TabButton active={activeTab === "chat"} onClick={() => setTab("chat")}>
              {t("tabs.chat")}
            </TabButton>
            {canConfigure && (
              <TabButton active={activeTab === "settings"} onClick={() => setTab("settings")}>
                {t("tabs.settings")}
              </TabButton>
            )}
          </div>
        </SheetHeader>

        {activeTab === "settings" ? (
          <div className="flex-1 overflow-y-auto px-5 py-4">
            <AgentSettings org={org} />
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              {messages.length === 0 && pending.length === 0 && (
                <div className="py-10 text-center">
                  <p className="text-sm font-medium text-text">{t("chat.empty.title")}</p>
                  <p className="mt-1 text-sm text-muted">{t("chat.empty.description")}</p>
                </div>
              )}
              {messages.map((m, i) => (
                <MessageBubble key={i} message={m} />
              ))}
              {pending.length > 0 && (
                <section aria-label={t("chat.pendingTitle")} className="space-y-2">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-muted">{t("chat.pendingTitle")}</h3>
                  {pending.map((action) => (
                    <PendingActionCard key={action.id} org={org} action={action} onResolved={onResolved} />
                  ))}
                </section>
              )}
              {chat.isPending && <p className="text-xs text-muted">{t("chat.sending")}</p>}
              <div ref={endRef} />
            </div>

            <form onSubmit={onSubmit} className="border-t border-line px-5 py-4">
              {chatError && (
                <p role="alert" className="mb-2 text-xs text-danger-text">
                  {chatError}
                </p>
              )}
              <div className="flex items-end gap-2">
                <Textarea
                  aria-label={t("chat.placeholder")}
                  placeholder={t("chat.placeholder")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onKeyDown}
                  rows={2}
                  className="min-h-0 flex-1 resize-none"
                />
                <Button type="submit" variant="default" size="icon" disabled={chat.isPending || draft.trim() === ""} aria-label={t("chat.send")}>
                  <Send />
                </Button>
              </div>
              {conversationId && (
                <button type="button" onClick={newConversation} className="mt-2 text-xs text-muted hover:text-text">
                  {t("chat.newConversation")}
                </button>
              )}
            </form>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={
        active
          ? "rounded-md bg-surface-2 px-3 py-1.5 text-sm font-medium text-text shadow-card"
          : "rounded-md px-3 py-1.5 text-sm text-muted hover:bg-hover hover:text-text"
      }
    >
      {children}
    </button>
  );
}

function MessageBubble({ message }: { message: AgentMessage }) {
  const { t } = useTranslation("agent");
  if (message.role === "tool") {
    return (
      <div className="rounded-lg border border-line bg-surface-2 p-2.5">
        <p className="font-mono text-xs text-muted">
          {t("chat.roles.tool")}
          {message.tool ? ` · ${message.tool}` : ""}
        </p>
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs text-text">{message.content}</pre>
      </div>
    );
  }
  const isUser = message.role === "user";
  return (
    <div className={isUser ? "flex flex-col items-end" : "flex flex-col items-start"}>
      <span className="mb-0.5 text-xs text-muted">{isUser ? t("chat.roles.user") : t("chat.roles.assistant")}</span>
      <div
        className={
          isUser
            ? "max-w-[85%] whitespace-pre-wrap rounded-lg bg-accent-soft px-3 py-2 text-sm text-text"
            : "max-w-[85%] whitespace-pre-wrap rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-text"
        }
      >
        {message.content}
      </div>
    </div>
  );
}
