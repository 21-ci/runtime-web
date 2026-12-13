import { Link } from "@tanstack/react-router";
import { Boxes, Globe, Clock, Database, ListTodo, Braces, Link2, Palette, Hash, Send, Cpu, FileJson, Hammer } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

// TEMPLATES lists the app templates; titleKey and blurbKey are keys in the apps namespace.
export const TEMPLATES = [
  { id: "http", titleKey: "templates.http.title", blurbKey: "templates.http.blurb", Icon: Globe },
  { id: "cron", titleKey: "templates.cron.title", blurbKey: "templates.cron.blurb", Icon: Clock },
  { id: "queue", titleKey: "templates.queue.title", blurbKey: "templates.queue.blurb", Icon: ListTodo },
  { id: "sqlite-crud", titleKey: "templates.sqliteCrud.title", blurbKey: "templates.sqliteCrud.blurb", Icon: Database },
  { id: "website", titleKey: "templates.website.title", blurbKey: "templates.website.blurb", Icon: Palette },
  { id: "shortener", titleKey: "templates.shortener.title", blurbKey: "templates.shortener.blurb", Icon: Link2 },
  { id: "rest-api", titleKey: "templates.restApi.title", blurbKey: "templates.restApi.blurb", Icon: Braces },
  { id: "kv-counter", titleKey: "templates.kvCounter.title", blurbKey: "templates.kvCounter.blurb", Icon: Hash },
  { id: "telegram-webhook", titleKey: "templates.telegramWebhook.title", blurbKey: "templates.telegramWebhook.blurb", Icon: Send },
  { id: "wasm-js-hello", titleKey: "templates.wasmJsHello.title", blurbKey: "templates.wasmJsHello.blurb", Icon: Cpu },
  { id: "wasm-js-json-api", titleKey: "templates.wasmJsJsonApi.title", blurbKey: "templates.wasmJsJsonApi.blurb", Icon: FileJson },
  { id: "wasm-rust-hello", titleKey: "templates.wasmRustHello.title", blurbKey: "templates.wasmRustHello.blurb", Icon: Hammer },
] as const;

/** Deno templates run on the runtime's JS engine; WASM ones are WebAssembly components. */
export const isWasmTemplate = (id: string) => id.startsWith("wasm-");
/** The WASM templates that need the console's JS → WASM compiler (the Rust one ships prebuilt). */
export const needsWasmBuild = (id: string) => id.startsWith("wasm-js-");

// NoApps is the empty project state: a create-app CTA that preselects the project.
export function NoApps({ org, project }: { org: string; project: string }) {
  const { t } = useTranslation("empty");
  return (
    <EmptyState entity="apps"
      icon={Boxes}
      title={t("noApps.title")}
      description={t("noApps.description")}
      action={
        <Button asChild variant="default">
          <Link to="/$org/apps/new" params={{ org }} search={{ project }}>
            {t("noApps.action")}
          </Link>
        </Button>
      }
    />
  );
}
