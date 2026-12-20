import { useState, type FormEvent, type KeyboardEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { AuthForm, FormField } from "@/components/auth/auth-form";
import { WasmDropzone } from "@/components/features/app-create/wasm-dropzone";
import { isWasmTemplate, TEMPLATES, wasmBuildLanguage } from "@/components/features/empty/no-apps";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Combobox } from "@/components/ui/combobox";
import { useAddEnvironment, useAppCapabilities, useCreateApp, useCreateProject, useEnvironments, useProjects, type Template } from "@/hooks/orgs";
import { useCan } from "@/hooks/authz";
import { ApiError, getCsrfToken } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { canUpload, MAX_WASM_UPLOAD, type WasmReport } from "@/lib/playground/inspect";
import { handleMutationError } from "@/lib/query";
import { isBranchEnvironment, slugError } from "@/lib/slug";
import { cn } from "@/lib/utils";
import { IconTile, type Hue } from "@/components/ui/icon-tile";
import { PageHeader } from "@/components/ui/page-header";
import { Cpu, GitBranch, LayoutTemplate, Plus, type LucideIcon } from "lucide-react";

// The colour of each template's tile, shared with the empty project state.
const TEMPLATE_HUE: Record<Template, Hue> = { http: "blue", cron: "pink", queue: "orange", "sqlite-crud": "teal", website: "green", shortener: "yellow", "rest-api": "purple", "kv-counter": "orange", "telegram-webhook": "blue", "wasm-js-hello": "purple", "wasm-js-json-api": "pink", "wasm-rust-hello": "red", "wasm-python-hello": "blue", "wasm-rust-src-hello": "orange", "wasm-c-hello": "teal", "wasm-cpp-hello": "green", "wasm-go-hello": "teal" };
type Source = "template" | "git" | "upload";
// Where the app's first version comes from. Each source shows only its own fields below.
const SOURCES: readonly { id: Source; icon: LucideIcon; hue: Hue }[] = [
  { id: "template", icon: LayoutTemplate, hue: "blue" },
  { id: "git", icon: GitBranch, hue: "orange" },
  { id: "upload", icon: Cpu, hue: "purple" },
];
import { toast } from "sonner";

type NewAppSearch = { project?: string };

// A raw body: the api helper only sends JSON.
async function uploadWasm(org: string, b: { project: string; environment: string; slug: string; name: string }, file: File) {
  const q = new URLSearchParams({ project: b.project, environment: b.environment, slug: b.slug, ...(b.name ? { name: b.name } : {}) });
  const csrf = getCsrfToken();
  const res = await fetch(`/api/orgs/${encodeURIComponent(org)}/apps/wasm?${q.toString()}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/wasm", ...(csrf ? { "X-CSRF-Token": csrf } : {}) },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as { slug?: string; error?: { code?: string; message?: string; details?: Record<string, unknown> } };
  if (!res.ok) throw new ApiError(res.status, body.error?.code ?? "unknown", body.error?.message ?? res.statusText, body.error?.details);
  return { slug: body.slug ?? b.slug };
}

export const Route = createFileRoute("/$org/apps/new")({
  validateSearch: (search: Record<string, unknown>): NewAppSearch => ({
    project: typeof search.project === "string" ? search.project : undefined,
  }),
  component: NewAppPage,
});

// NewAppPage creates an app. The environment list comes from the chosen project, so an app can
// only be created into an environment the project defines.
function NewAppPage() {
  const { t } = useTranslation(["apps", "common", "operator"]);
  const { org } = Route.useParams();
  const { project: initialProject } = Route.useSearch();
  const navigate = useNavigate();
  const projects = useProjects(org);
  const create = useCreateApp(org);
  const createProject = useCreateProject(org);
  const addEnvironment = useAddEnvironment(org);
  const caps = useAppCapabilities(org);
  const buildLanguages = caps.data?.wasm_languages ?? (caps.data?.wasm_build ? ["js"] : []);
  const canBuild = (id: string) => { const l = wasmBuildLanguage(id); return l === null || buildLanguages.includes(l); };

  const [projectChoice, setProjectChoice] = useState(initialProject ?? "");
  const project = projectChoice || projects.data?.[0]?.slug || "";
  const envs = useEnvironments(org, project);
  const canGit = useCan(org, project || undefined)("app.git.manage") !== false;

  const [envChoice, setEnvChoice] = useState("");
  // A branch's environment goes away with the branch, so it is never the default.
  const environment = envs.data?.includes(envChoice) ? envChoice : (envs.data?.find((e) => !isBranchEnvironment(e)) ?? envs.data?.[0] ?? "");
  const [slugText, setSlugText] = useState("");
  const liveSlugError = slugError(slugText.trim());

  const [template, setTemplate] = useState<Template>("http");
  const [source, setSource] = useState<Source>("template");
  const git = source === "git";
  const [wasm, setWasm] = useState<File | null>(null);
  // What the pre-flight read found in the chosen component: it decides whether Create is offered.
  const [wasmReport, setWasmReport] = useState<WasmReport | null>(null);
  const [uploading, setUploading] = useState(false);
  // Why Create is unavailable, shown next to it instead of a silently disabled button.
  const loadFailed = projects.isError || (project !== "" && envs.isError);
  const retryLoad = () => void (projects.isError ? projects.refetch() : envs.refetch());
  const disabledReason = projects.isError
    ? t("new.projectsFailed")
    : project !== "" && envs.isError
      ? t("new.environmentsFailed")
      : projects.isPending
    ? t("new.loadingProjects")
    : !project
      ? t("new.noProjects")
      : envs.isPending
        ? t("new.loadingEnvironments")
        : envs.data && envs.data.length === 0
          ? t("new.noEnvironments")
          : source === "git" && !canGit
            ? t("new.gitNeedsRole")
            : source === "template" && !canBuild(template)
            ? t("new.wasm.buildUnavailable")
            : source === "upload" && wasm && (wasm.size > MAX_WASM_UPLOAD || !wasmReport || !canUpload(wasmReport))
              ? wasmReport || wasm.size > MAX_WASM_UPLOAD ? t("new.wasm.blocked") : t("new.wasm.checking")
              : null;
  const [errors, setErrors] = useState<Record<string, string>>({});
  function onKindKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const order = [...TEMPLATES.filter((k) => !isWasmTemplate(k.id)), ...TEMPLATES.filter((k) => isWasmTemplate(k.id))];
    const next = (order.findIndex((k) => k.id === template) + step + order.length) % order.length;
    setTemplate(order[next]!.id);
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  function onSourceKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (SOURCES.findIndex((s) => s.id === source) + step + SOURCES.length) % SOURCES.length;
    setSource(SOURCES[next]!.id);
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const slug = String(form.get("slug") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();
    const next: Record<string, string> = {};
    if (!project) next.project = t("new.chooseProject");
    if (!environment) next.environment = t("new.chooseEnvironment");
    if (!slug) next.slug = t("new.enterName");
    else if (liveSlugError) next.slug = liveSlugError;
    if (source === "upload" && !wasm) next.file = t("new.wasm.required");
    else if (source === "upload" && disabledReason) next.file = disabledReason;
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    if (source === "upload") {
      if (!wasm) return;
      setUploading(true);
      void uploadWasm(org, { project, environment, slug, name }, wasm)
        .then((app) => navigate({ to: "/$org/apps/$app", params: { org, app: app.slug } }))
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.code === "slug_taken") setErrors({ slug: t("new.slugTaken") });
          else setErrors({ file: err instanceof ApiError && err.fieldErrors().file ? t("operator:wasm.notWasm") : errorMessage(err) });
        })
        .finally(() => setUploading(false));
      return;
    }

    create.mutate(
      { project, environment, slug, template: git ? "http" : template, name: name || undefined },
      {
        onSuccess: (app) => {
          if (git) void navigate({ to: "/$org/apps/$app/settings", params: { org, app: app.slug }, search: { section: "git" } });
          else void navigate({ to: "/$org/apps/$app", params: { org, app: app.slug } });
        },
        onError: (err) => {
          if (!(err instanceof ApiError)) {
            toast.error(t("new.failed"));
            return;
          }
          if (err.code === "slug_taken") setErrors({ slug: t("new.slugTaken") });
          else if (err.fieldErrors().slug === "pattern") setErrors({ slug: t("new.slugPattern") });
          else if (Object.keys(err.fieldErrors()).length > 0) setErrors(err.fieldErrors());
          else handleMutationError(err);
        },
      },
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader icon={Plus} entity="apps" title={t("new.title")} description={t("new.description")} />

      <AuthForm errors={errors} onSubmit={onSubmit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="project">{t("new.project")}</Label>
            <Combobox
              id="project"
              value={project}
              options={(projects.data ?? []).map((p) => ({ value: p.slug, label: p.name }))}
              onValueChange={(v) => {
                setProjectChoice(v);
                setEnvChoice("");
              }}
              onCreate={(text) => {
                const slug = text.toLowerCase();
                createProject.mutate(
                  { slug, name: text === slug ? undefined : text, environments: ["production"] },
                  {
                    onSuccess: (p) => {
                      setProjectChoice(p.slug);
                      setEnvChoice("");
                    },
                    onError: (err) => handleMutationError(err),
                  },
                );
              }}
              createLabel={(text) => t("new.createProject", { name: text })}
              validateNew={(text) => slugError(text.toLowerCase())}
              searchPlaceholder={t("new.searchProject")}
              emptyLabel={t("new.noMatch")}
              busy={createProject.isPending}
              disabled={createProject.isPending}
              invalid={!!errors.project}
              aria-label={t("new.project")}
            />
            {errors.project ? <p className="text-sm text-danger">{errors.project}</p> : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="environment">{t("new.environment")}</Label>
            <Combobox
              id="environment"
              value={environment}
              options={(envs.data ?? []).map((e) => ({ value: e, label: isBranchEnvironment(e) ? t("new.branchEnvironment", { environment: e }) : e }))}
              onValueChange={setEnvChoice}
              onCreate={
                project
                  ? (text) => {
                      const name = text.toLowerCase();
                      addEnvironment.mutate(
                        { project, name },
                        { onSuccess: () => setEnvChoice(name), onError: (err) => handleMutationError(err) },
                      );
                    }
                  : undefined
              }
              createLabel={(text) => t("new.createEnvironment", { name: text })}
              validateNew={(text) => slugError(text.toLowerCase())}
              placeholder={envs.isPending && project !== "" ? t("new.loadingEnvironments") : undefined}
              searchPlaceholder={t("new.searchEnvironment")}
              emptyLabel={t("new.noMatch")}
              disabled={(envs.isPending && project !== "") || addEnvironment.isPending}
              busy={envs.isPending && project !== ""}
              invalid={!!errors.environment}
              aria-label={t("new.environment")}
            />
            {isBranchEnvironment(environment) ? <p className="text-sm text-muted">{t("new.branchEnvironmentHint")}</p> : null}
            {errors.environment ? <p className="text-sm text-danger">{errors.environment}</p> : null}
          </div>
        </div>

        <FormField
          label={t("new.appName")}
          name="slug"
          value={slugText}
          onChange={(e) => {
            setSlugText(e.target.value);
            if (errors.slug) setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== "slug")));
          }}
          error={errors.slug ?? liveSlugError ?? undefined}
          hint={t("new.appNameHint")}
          autoComplete="off"
        />
        <FormField label={t("new.displayName")} name="name" autoComplete="off" />

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("new.source.label")}</legend>
          <div role="radiogroup" aria-label={t("new.source.label")} onKeyDown={onSourceKey} className="grid gap-2 sm:grid-cols-3">
            {SOURCES.map(({ id, icon: Icon, hue }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={source === id}
                tabIndex={source === id ? 0 : -1}
                onClick={() => setSource(id)}
                className={cn(
                  "flex min-h-11 min-w-0 cursor-pointer items-start gap-3 rounded-lg border bg-surface px-3 py-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                  source === id ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong",
                )}
              >
                <IconTile icon={Icon} hue={hue} size="md" solid />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{t(`new.source.${id}`)}</span>
                  <span className="block text-[13px] text-muted">{t(`new.source.${id}Hint`)}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        {source === "git" ? <p className="text-sm text-muted">{t("new.source.gitNext")}</p> : null}

        {source === "template" ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">{t("new.template")}</legend>
            <div role="radiogroup" aria-label={t("new.template")} onKeyDown={onKindKey} className="flex flex-col gap-4">
              {(["deno", "wasm"] as const).map((group) => (
                <div key={group} className="flex flex-col gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">{t(`new.group.${group}`)}</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {TEMPLATES.filter((k) => isWasmTemplate(k.id) === (group === "wasm")).map(({ id, titleKey, blurbKey, Icon }) => {
                      const checked = template === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          tabIndex={checked ? 0 : -1}
                          onClick={() => setTemplate(id)}
                          className={cn(
                            "flex h-full min-w-0 cursor-pointer items-center gap-3 rounded-lg border bg-surface p-3 text-left shadow-card outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                            checked ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong",
                          )}
                        >
                          <IconTile icon={Icon} hue={TEMPLATE_HUE[id]} size="md" solid />
                          <span className="min-w-0">
                            <span className="block break-words text-sm font-medium">{t(titleKey)}</span>
                            <span className="block break-words text-[13px] text-muted">{t(blurbKey)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>
        ) : null}

        {source === "upload" ? <WasmDropzone file={wasm} onFile={setWasm} onReport={setWasmReport} error={errors.file} /> : null}

        <div className="flex flex-wrap items-center justify-end gap-3">
          {disabledReason ? (
            <p id="create-disabled-reason" className="text-sm text-muted">
              {disabledReason}
            </p>
          ) : null}
          {loadFailed ? (
            <Button type="button" variant="secondary" onClick={retryLoad}>
              {t("common:retry")}
            </Button>
          ) : null}
          <Button
            type="submit"
            variant="default"
            disabled={create.isPending || uploading || disabledReason !== null}
            aria-describedby={disabledReason ? "create-disabled-reason" : undefined}
          >
            {git ? t("new.createConnect") : t("new.create")}
          </Button>
        </div>
      </AuthForm>
    </div>
  );
}
