import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useMe } from "@/components/features/security/hooks";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SectionCard } from "@/components/ui/section-card";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

import { AVATAR_ICONS, UserAvatar, type Avatar } from "./user-avatar";

const EMOJI = ["😀", "😎", "🤓", "🥳", "🤖", "👾", "🦊", "🐼", "🐙", "🦄", "🌵", "🍀", "🔥", "⚡", "🚀", "🎧", "☕", "🎨"];
const LIMIT = 150_000;

// resize crops to a centred square at 256px and lowers quality until the data URL fits the server cap.
async function resize(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  canvas.getContext("2d")!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
  for (const q of [0.9, 0.8, 0.65, 0.5]) {
    const url = canvas.toDataURL("image/webp", q);
    if (url.length <= LIMIT) return url;
  }
  throw new Error("too large");
}

export function AvatarSection() {
  const { t } = useTranslation("security");
  const me = useMe();
  const [open, setOpen] = useState(false);
  const name = me.data?.user.name ?? me.data?.user.email ?? "?";
  return (
    <SectionCard title={t("avatar.title")} description={t("avatar.description")}>
      <div className="flex items-center gap-4">
        <UserAvatar name={name} avatar={me.data?.avatar} size="xl" />
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {t("avatar.change")}
        </Button>
      </div>
      {open ? <AvatarDialog name={name} current={me.data?.avatar ?? null} onOpenChange={setOpen} /> : null}
    </SectionCard>
  );
}

function AvatarDialog({ name, current, onOpenChange }: { name: string; current: Avatar | null; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation("security");
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Avatar | null>(current);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (a: Avatar | null) => (a ? api.put<Avatar>("/me/avatar", a) : api.del("/me/avatar")),
    meta: { skipGlobalError: true },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      toast.success(t("avatar.saved"));
      onOpenChange(false);
    },
    onError: (e) => setError(`${t("avatar.failed")} ${e instanceof Error ? e.message : ""}`.trim()),
  });

  async function pick(f: File | undefined) {
    if (!f) return;
    setError(null);
    try {
      setDraft({ kind: "image", value: await resize(f) });
    } catch {
      setError(t("avatar.badImage"));
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("avatar.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("avatar.dialogHint")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-4">
          <UserAvatar name={name} avatar={draft} size="xl" />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => file.current?.click()}>
              <ImageUp aria-hidden="true" /> {t("avatar.upload")}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)} disabled={!draft}>
              <Trash2 aria-hidden="true" /> {t("avatar.remove")}
            </Button>
          </div>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label={t("avatar.upload")} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <div role="group" aria-label={t("avatar.pickGlyph")} className="grid grid-cols-6 gap-1.5 sm:grid-cols-9">
          {Object.entries(AVATAR_ICONS).map(([key, Icon]) => (
            <GlyphButton key={key} label={key} active={draft?.kind === "icon" && draft.value === key} onClick={() => setDraft({ kind: "icon", value: key })}>
              <Icon className="size-5" aria-hidden="true" />
            </GlyphButton>
          ))}
          {EMOJI.map((e) => (
            <GlyphButton key={e} label={e} active={draft?.kind === "icon" && draft.value === e} onClick={() => setDraft({ kind: "icon", value: e })}>
              <span className="text-xl leading-none">{e}</span>
            </GlyphButton>
          ))}
        </div>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t("avatar.cancel")}</Button>
          <Button onClick={() => save.mutate(draft)} disabled={save.isPending}>{t("avatar.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GlyphButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn("grid size-10 cursor-pointer place-items-center rounded-lg border border-line bg-field text-muted outline-none transition-colors hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus", active && "border-accent bg-hover text-text ring-2 ring-accent")}
    >
      {children}
    </button>
  );
}
