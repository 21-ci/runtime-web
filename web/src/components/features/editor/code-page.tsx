import { Link, useBlocker } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, FileCode2, Loader2, PanelRight, Rocket, Save, ScrollText } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { LogsView } from "@/components/features/logs/logs-view";
import { usePromoteAndWait } from "@/components/features/deployments/use-versions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCopy } from "@/components/layout/entity-menus";
import { useContextMenu } from "@/components/ui/context-menu";
import { Kbd } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { cn } from "@/lib/utils";

import { AppPreview } from "./app-preview";
import { Splitter, usePersistedSize } from "./splitter";
import { useAppView, useCanDeploy, useFiles, useSaveFiles, useVersionState, type BuildDetails, type Diagnostic, type Files } from "./hooks";

// CodeMirror and the TS worker live in this lazy chunk only.
const CodeEditor = lazy(() => import("./cm-editor"));

// base: the loaded files the draft is built on. saved: the last snapshot saved from this draft
// (the dirty baseline until the files query reloads).
type Draft = { base: Files; files: Record<string, string>; saved?: Record<string, string> };

const PREVIEW_KEY = "rt-code-preview";
const LOGS_KEY = "rt-code-logs";

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, v: boolean) {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    // Storage blocked: the choice still applies for this page view.
  }
}

// One file in the list; right-click opens it or copies its name or contents.
function FileRow({ path, active, entry, contents, onOpen, entryLabel }: { path: string; active: boolean; entry: boolean; contents: string; onOpen: () => void; entryLabel: string }) {
  const { t } = useTranslation("common");
  const copy = useCopy();
  const menu = useContextMenu(() => [
    { heading: path },
    { label: t("ctx.open"), onSelect: onOpen },
    { separator: true },
    { label: t("ctx.copyPath"), onSelect: () => copy(path) },
    { label: t("ctx.copyValue"), onSelect: () => copy(contents) },
  ]);
  return (
    <li {...menu.bind}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex h-7 w-full items-center gap-2 rounded-md px-2 text-[13px] outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
          active ? "bg-active font-medium text-text" : "text-muted hover:text-text",
        )}
      >
        <FileCode2 className="size-3.5 shrink-0 text-tag-blue-text" aria-hidden="true" />
        <span className="truncate">{path}</span>
        {entry ? <span className="ml-auto text-[10px] uppercase tracking-wide text-muted">{entryLabel}</span> : null}
      </button>
      {menu.menu}
    </li>
  );
}

// CodePage is the val.town-style editor: a toolbar, the file list, the editor, a collapsible
// preview pane on the right and a logs dock at the bottom.
export function CodePage({ org, app }: { org: string; app: string }) {
  const view = useAppView(org, app);
  const files = useFiles(org, app);
  const canDeploy = useCanDeploy(org, view.data?.project);
  const save = useSaveFiles(org, app);
  const promote = usePromoteAndWait(org, app);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [failure, setFailure] = useState<BuildDetails | null>(null);
  const [staleOpen, setStaleOpen] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(() => readFlag(PREVIEW_KEY, true));
  const [logsOpen, setLogsOpen] = useState(() => readFlag(LOGS_KEY, false));
  const [deployOpen, setDeployOpen] = useState(false);
  const [railW, setRailW, resetRailW] = usePersistedSize("rt-code-rail-w", 208, 140, 420);
  const [previewW, setPreviewW, resetPreviewW] = usePersistedSize("rt-code-preview-w", 460, 280, 900);
  const [logsH, setLogsH, resetLogsH] = usePersistedSize("rt-code-logs-h", 256, 120, 640);
  // The newest saved version: the one Deploy would make live.
  const latest = savedVersion ?? (files.data?.version || null); // 0: nothing pushed yet, only a starter
  const version = useVersionState(org, app, latest);
  const { t } = useTranslation("editor");

  const data = files.data;
  const own = !!draft && draft.base === data;
  const current = data ? (own ? draft.files : data.files) : null;
  const baseline = own && draft.saved ? draft.saved : data?.files;
  const dirty = !!data && current !== baseline;
  const readOnly = !data || data.read_only || data.kind === "wasm" || canDeploy !== true;
  const path = data ? (active && current && active in current ? active : data.entry) : "";

  const doSave = useCallback(
    async (etag?: string) => {
      if (!data || !current || readOnly || save.isPending) return;
      const tag = etag ?? view.data?.etag;
      if (!tag) return;
      setFailure(null);
      try {
        const res = await save.mutateAsync({ entry: data.entry, files: current, etag: tag });
        // Only move the dirty baseline; keep edits typed while the save was in flight.
        setDraft((d) => ({ base: data, files: d && d.base === data ? d.files : current, saved: current }));
        setSavedVersion(res.version.version);
        setPreviewKey((k) => k + 1);
        toast.success(res.version.live ? t("saved", { version: res.version.version }) : t("savedNotLive", { version: res.version.version }));
      } catch (err) {
        if (err instanceof ApiError && err.code === "stale") setStaleOpen(true);
        else if (err instanceof ApiError && err.status === 422) {
          const d = (err.details ?? {}) as Partial<BuildDetails>;
          setFailure({ reason: d.reason ?? err.code, message: d.message ?? err.message, diagnostics: d.diagnostics, version: d.version });
        } else toast.error(errorMessage(err));
      }
    },
    [data, current, readOnly, save, view.data?.etag, t],
  );

  const saveRef = useRef(doSave);
  useEffect(() => {
    saveRef.current = doSave;
  });

  // ⌘S / Ctrl+S anywhere on the page. The editor handles it itself when focused (defaultPrevented).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && !e.defaultPrevented) {
        e.preventDefault();
        void saveRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Unsaved edits: confirm before an in-app navigation, and let the browser warn on unload.
  const blocker = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: () => dirty, withResolver: true });

  const getFiles = useCallback(() => current ?? {}, [current]);
  const onChange = useCallback(
    (text: string) => {
      if (!data || !current || current[path] === text) return;
      setDraft((d) => ({ ...(d && d.base === data ? d : {}), base: data, files: { ...current, [path]: text } }));
    },
    [data, current, path],
  );

  function togglePreview() {
    setPreviewOpen((v) => {
      writeFlag(PREVIEW_KEY, !v);
      return !v;
    });
  }
  function toggleLogs() {
    setLogsOpen((v) => {
      writeFlag(LOGS_KEY, !v);
      return !v;
    });
  }

  if (view.isError || files.isError) {
    return (
      <div className="p-6">
        <QueryError
          error={view.error ?? files.error}
          onRetry={() => {
            void view.refetch();
            void files.refetch();
          }}
          notFoundTitle={t("appNotFound")}
          notFoundDescription={t("appNotFoundHint")}
        />
      </div>
    );
  }
  if (!view.data || !data || !current) {
    return (
      <div className="flex flex-col gap-3 p-4" aria-busy="true">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-[60vh] w-full" />
      </div>
    );
  }

  const wasm = data.kind === "wasm";
  const live = view.data.live_version;
  // Deploy makes the newest SAVED version live, so unsaved edits (dirty) must be saved first or they would be skipped.
  const deployable = canDeploy === true && latest !== null && latest !== live && version.data?.build_state === "ready";
  const diagnostics = failure?.diagnostics ?? [];
  const fileDiags = diagnostics.filter((d) => !d.file || d.file === path);
  const paths = Object.keys(current).sort();

  return (
    <div className="flex min-h-0 flex-1 flex-col md:h-[calc(100dvh-123px)]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-bg px-3">
        <p className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="hidden text-muted sm:inline">{t("breadcrumb")}</span>
          <span className="hidden text-muted/60 sm:inline">/</span>
          <span className="truncate font-medium">{path}</span>
          {dirty ? <span className="text-muted" aria-hidden="true">•</span> : null}
        </p>
        <div className="ml-auto flex items-center gap-1.5">
          <StatusPill org={org} app={app} pending={save.isPending} version={latest} live={live} state={version.data?.build_state} />
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={previewOpen}
            onClick={togglePreview}
            title={t("preview.toggle")}
          >
            <PanelRight aria-hidden="true" /> <span className="sr-only sm:not-sr-only">{t("preview.button")}</span>
          </Button>
          {deployable && (
            <Button
              variant="default"
              size="sm"
              title={dirty ? t("deployDirty", { version: latest }) : t("deployTitle", { version: latest })}
              disabled={promote.isPending || save.isPending || dirty}
              onClick={() => setDeployOpen(true)}
            >
              {promote.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Rocket aria-hidden />}
              {t("deploy")}
            </Button>
          )}
          {!readOnly && (
            <Button variant={deployable ? "secondary" : "default"} size="sm" onClick={() => void doSave()} disabled={save.isPending} aria-keyshortcuts="Meta+S Control+S">
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Save aria-hidden />}
              {dirty ? t("saveDirty") : t("save")}
              <Kbd className="hidden bg-transparent text-on-primary/80 md:inline">⌘S</Kbd>
            </Button>
          )}
        </div>
      </header>

      {data.kind === "wasm-js" || data.kind === "wasm-src" ? (
        <p role="note" className="border-b border-line bg-panel px-4 py-1.5 text-[13px] text-muted">
          {t(data.kind === "wasm-js" ? "wasmJs" : "wasmSrc")}
        </p>
      ) : wasm ? (
        <p role="note" className="border-b border-line bg-panel px-4 py-2 text-sm">
          {t("wasm")}
        </p>
      ) : readOnly ? (
        <p role="note" className="border-b border-line bg-panel px-4 py-1.5 text-[13px] text-muted">
          {canDeploy === false ? t("readOnlyAccess") : t("readOnlyVersion")}
        </p>
      ) : latest === null ? (
        <p role="note" className="border-b border-line bg-panel px-4 py-1.5 text-[13px] text-muted">
          {t("firstPush")}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="hidden shrink-0 flex-col bg-panel md:flex" style={{ width: railW }} aria-label={t("files.title")}>
          <p className="px-3 pb-1 pt-3 text-[11px] font-semibold text-muted">{t("files.title")}</p>
          <ul className="flex flex-col gap-px px-2">
            {paths.map((p) => (
              <FileRow
                key={p}
                path={p}
                active={p === path}
                entry={p === data.entry}
                contents={current?.[p] ?? ""}
                onOpen={() => setActive(p)}
                entryLabel={t("files.entry")}
              />
            ))}
          </ul>
        </aside>
        <Splitter className="hidden md:block" axis="x" sign={1} size={railW} min={140} max={420} onResize={setRailW} onReset={resetRailW} label={t("resize.files")} />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {paths.length > 1 && (
            <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-sm md:hidden">
              <span className="text-muted">{t("files.select")}</span>
              <Select value={path} onValueChange={setActive}>
                <SelectTrigger aria-label={t("files.select")} className="h-8 w-auto min-w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {paths.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {wasm ? null : (
            <div className="min-h-[50vh] flex-1 md:min-h-0">
              <Suspense fallback={<Skeleton className="h-full w-full rounded-none" />}>
                <CodeEditor
                  path={path}
                  value={current[path] ?? ""}
                  readOnly={readOnly}
                  onChange={onChange}
                  onSave={() => void saveRef.current()}
                  diagnostics={fileDiags}
                  getFiles={getFiles}
                />
              </Suspense>
            </div>
          )}
          {failure && <Problems failure={failure} />}
        </div>

        {previewOpen ? (
          <Splitter className="hidden lg:block" axis="x" sign={-1} size={previewW} min={280} max={900} onResize={setPreviewW} onReset={resetPreviewW} label={t("resize.preview")} />
        ) : null}
        <section
          aria-label={t("preview.label")}
          style={{ ["--preview-w" as string]: `${previewW}px` }}
          className={cn(
            "flex min-h-[260px] flex-col gap-2 border-t border-line bg-panel p-2 md:min-h-0 lg:w-[var(--preview-w)] lg:shrink-0 lg:border-t-0",
            !previewOpen && "hidden",
          )}
        >
          {latest !== null && latest !== live ? (
            <p className="px-1 text-[12px] text-muted">{live === null ? t("preview.nothingLive") : t("preview.liveOnly", { version: live })}</p>
          ) : null}
          <AppPreview org={org} app={app} url={view.data.url} title={t("preview.frame")} refreshKey={previewKey} className="min-h-[200px] flex-1 shadow-none" barClassName="bg-surface" />
        </section>
      </div>

      {logsOpen ? <Splitter axis="y" sign={-1} size={logsH} min={120} max={640} onResize={setLogsH} onReset={resetLogsH} label={t("resize.logs")} /> : null}
      <section aria-label={t("logsDock")} className={cn("shrink-0 bg-panel", !logsOpen && "border-t border-line")}>
        <button
          type="button"
          onClick={toggleLogs}
          aria-expanded={logsOpen}
          className="flex h-9 w-full items-center gap-2 px-3 text-[13px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        >
          <ScrollText className="size-4" aria-hidden="true" />
          {t("logs")}
          {logsOpen ? <ChevronDown className="ml-auto size-4" aria-hidden="true" /> : <ChevronUp className="ml-auto size-4" aria-hidden="true" />}
        </button>
        {logsOpen ? (
          <div className="border-t border-line" style={{ height: logsH }}>
            <LogsView org={org} app={app} compact />
          </div>
        ) : null}
      </section>

      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") blocker.reset();
        }}
        title={t("leave.title")}
        description={<p>{t("leave.description")}</p>}
        confirmLabel={t("leave.confirm")}
        onConfirm={() => {
          if (blocker.status === "blocked") blocker.proceed();
        }}
      />

      <ConfirmDialog
        open={deployOpen}
        onOpenChange={setDeployOpen}
        title={t("deployConfirm.title", { version: latest })}
        description={<p>{t("deployConfirm.description", { version: latest, live: live ?? "-" })}</p>}
        confirmLabel={t("deployConfirm.confirm", { version: latest })}
        destructive={false}
        onConfirm={() => {
          setDeployOpen(false);
          if (latest === null) return;
          promote.mutate({ version: latest, etag: view.data.etag }, { onSuccess: () => setPreviewKey((k) => k + 1) });
        }}
      />

      <Dialog open={staleOpen} onOpenChange={setStaleOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("stale.title")}</DialogTitle>
            <DialogDescription>{t("stale.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={async () => {
                const [v, f] = await Promise.all([view.refetch(), files.refetch()]);
                if (v.isError || f.isError) return; // keep the local draft until the fresh source arrives
                setStaleOpen(false);
                setDraft(null);
                setSavedVersion(null);
                setFailure(null);
              }}
            >
              {t("stale.reload")}
            </Button>
            <Button
              variant="danger-solid"
              onClick={async () => {
                setStaleOpen(false);
                const fresh = await view.refetch();
                if (fresh.data) void doSave(fresh.data.etag);
              }}
            >
              {t("stale.overwrite")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatusPill(props: { org: string; app: string; pending: boolean; version: number | null; live: number | null; state?: string }) {
  const { org, app, pending, version, live, state } = props;
  const { t } = useTranslation("editor");
  if (pending || state === "pending" || state === "building") {
    return (
      <Badge variant="warning" role="status">
        <Loader2 className="animate-spin" aria-hidden /> {t("status.building")}
      </Badge>
    );
  }
  if (version === null) return null;
  if (state === "failed") {
    return (
      <Link to="/$org/apps/$app/deployments" params={{ org, app }} role="status">
        <Badge variant="danger" dot>
          {t("status.failed", { version })}
        </Badge>
      </Link>
    );
  }
  if (version !== live) {
    return (
      <Link to="/$org/apps/$app/deployments" params={{ org, app }} aria-label={t("status.savedLabel", { version })}>
        <Badge variant="info" dot>
          {t("status.saved", { version })}
        </Badge>
      </Link>
    );
  }
  return (
    <Link to="/$org/apps/$app/deployments" params={{ org, app }} aria-label={t("status.liveLabel", { version })}>
      <Badge variant="success" dot>
        {t("status.live", { version })}
      </Badge>
    </Link>
  );
}

function Problems({ failure }: { failure: BuildDetails }) {
  const { t } = useTranslation("editor");
  const diags: Diagnostic[] = failure.diagnostics ?? [];
  return (
    <div role="alert" className="border-t border-danger/30 bg-danger-soft p-3 text-sm text-danger-text">
      <p className="font-semibold">
        {failure.version
          ? t("problems.failedVersion", { version: failure.version, message: failure.message })
          : t("problems.failed", { message: failure.message })}
      </p>
      {diags.length > 0 && (
        <ul aria-label={t("problems.list")} className="mt-2 flex flex-col gap-1 font-mono text-xs">
          {diags.map((d, i) => (
            <li key={i}>
              <span className="font-semibold">{[d.file, d.line, d.column].filter((x) => x !== undefined).join(":")}</span>{" "}
              {d.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
