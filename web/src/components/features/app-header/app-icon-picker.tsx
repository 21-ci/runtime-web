import { Pencil } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EntityTile, IconTile, type Hue } from "@/components/ui/icon-tile";
import { useAppIcons, useSetAppIcon } from "@/hooks/orgs";
import { APP_HUES, APP_ICONS } from "@/lib/app-icons";
import { errorMessage } from "@/lib/error-message";
import { cn } from "@/lib/utils";

const SWATCH: Record<Hue, string> = {
  gray: "bg-tag-gray-solid", brown: "bg-tag-brown-solid", orange: "bg-tag-orange-solid", yellow: "bg-tag-yellow-solid",
  green: "bg-tag-green-solid", blue: "bg-tag-blue-solid", purple: "bg-tag-purple-solid", pink: "bg-tag-pink-solid",
  red: "bg-tag-red-solid", teal: "bg-tag-teal-solid",
};

// The app's tile in the header. With edit rights, clicking it opens a picker for the icon and colour;
// the choice is saved on the console and shows wherever the app's tile does.
export function AppIconPicker({ org, slug, canEdit }: { org: string; slug: string; canEdit: boolean }) {
  const { t } = useTranslation("app-header");
  const icons = useAppIcons(org);
  const set = useSetAppIcon(org, slug);
  const [open, setOpen] = useState(false);
  const chosen = icons.data?.[slug];
  const Icon = chosen ? APP_ICONS[chosen.icon] : undefined;
  const hue = (chosen && (APP_HUES as readonly string[]).includes(chosen.hue) ? chosen.hue : "blue") as Hue;
  const [draftIcon, setDraftIcon] = useState<string | null>(null);
  const [draftHue, setDraftHue] = useState<Hue | null>(null);
  const curIcon = draftIcon ?? chosen?.icon ?? "box";
  const curHue = draftHue ?? hue;

  const tile = Icon ? <IconTile icon={Icon} hue={hue} size="md" solid /> : <EntityTile kind="app" name={slug} size="md" />;
  if (!canEdit) return tile;

  function save() {
    set.mutate({ icon: curIcon, hue: curHue }, { onSuccess: () => setOpen(false) });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setDraftIcon(null);
          setDraftHue(null);
          setOpen(true);
        }}
        aria-label={t("icon.change")}
        title={t("icon.change")}
        className="group relative shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {tile}
        <span className="absolute -bottom-1 -right-1 hidden size-4 place-items-center rounded-full border border-line bg-bg text-muted group-hover:grid group-focus-visible:grid">
          <Pencil className="size-2.5" aria-hidden="true" />
        </span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("icon.title")}</DialogTitle>
            <DialogDescription>{t("icon.description")}</DialogDescription>
          </DialogHeader>
          <div role="radiogroup" aria-label={t("icon.icons")} className="grid grid-cols-6 gap-1.5">
            {Object.entries(APP_ICONS).map(([id, I]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={curIcon === id}
                aria-label={t(`icon.names.${id}` as "icon.title")}
                title={t(`icon.names.${id}` as "icon.title")}
                onClick={() => setDraftIcon(id)}
                className={cn(
                  "grid h-10 place-items-center rounded-lg border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                  curIcon === id ? "border-accent bg-accent-pale ring-1 ring-accent" : "border-line hover:bg-hover",
                )}
              >
                <I className="size-5" aria-hidden="true" />
              </button>
            ))}
          </div>
          <div role="radiogroup" aria-label={t("icon.colors")} className="flex flex-wrap gap-2">
            {APP_HUES.map((h) => (
              <button
                key={h}
                type="button"
                role="radio"
                aria-checked={curHue === h}
                aria-label={t(`icon.hues.${h}` as "icon.title")}
                title={t(`icon.hues.${h}` as "icon.title")}
                onClick={() => setDraftHue(h)}
                className={cn(
                  "size-7 rounded-full border-2 outline-none focus-visible:ring-2 focus-visible:ring-focus",
                  SWATCH[h],
                  curHue === h ? "border-text" : "border-transparent",
                )}
              />
            ))}
          </div>
          {set.isError ? <p role="alert" className="text-sm text-danger">{errorMessage(set.error)}</p> : null}
          <div className="flex items-center justify-between gap-3">
            <IconTile icon={APP_ICONS[curIcon] ?? APP_ICONS.box!} hue={curHue} size="lg" solid />
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                {t("icon.cancel")}
              </Button>
              <Button type="button" onClick={save} disabled={set.isPending}>
                {t("icon.save")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
