// The agent's tools. Each wraps an existing service function under the caller's own OrgCtx, so the
// service's permission checks apply at execution time, not when the model proposed the call.

import * as A from "../apps/service.ts";
import { sha256Hex } from "../crypto/hash.ts";
import { deploy } from "../git/deploy.ts";
import { deployLinkedHead } from "../git/deliveries.ts";
import { createLink, deleteLink, getLink, updateLink } from "../git/links.ts";
import { invalid, notFound } from "../http/errors.ts";
import { createProject, deleteProject, getProject, listProjects, parseCreate, parsePatch, updateProject } from "../keys/projects.ts";
import { addDomain, listDomains, removeDomain, viewOf } from "../domains/domains.ts";
import { authorize } from "../orgs/members.ts";
import { rt } from "../runtime/errors.ts";
import type { Base, Resource } from "./runs.ts";
import { SLUG_RE } from "../apps/slug.ts";

type Args = Record<string, unknown>;

function omit(a: Args, key: string): Args {
  const copy = { ...a };
  Reflect.deleteProperty(copy, key);
  return copy;
}

/** One field an action would change. `secret` marks a proposed value that is about to be stored as one. */
export interface Change {
  path: string;
  before: unknown;
  after: unknown;
  secret?: boolean;
}

/** Tools whose success creates a version: the console then follows that version's build and activation. */
export const VERSIONED_TOOLS = new Set(["create_app", "trigger_deploy"]);

const PROJECT_TOOLS = new Set(["get_project", "create_project", "update_project", "delete_project"]);

/** What a tool call is about: the Project or the App it names. */
export function resourceOf(t: Tool, a: Args): Resource {
  if (PROJECT_TOOLS.has(t.name)) return { type: "project", id: String(a.project ?? a.slug ?? "") };
  return { type: "app", id: String(a.app ?? a.slug ?? "") };
}

/** For a tool with no field view: the one fact that it creates or removes its target. */
export function plainDiff(tool: string): Change[] | null {
  if (tool.startsWith("create_") || tool === "link_git" || tool === "add_domain") return [{ path: "*", before: "absent", after: "created" }];
  if (tool.startsWith("delete_") || tool === "unlink_git" || tool === "remove_domain") return [{ path: "*", before: "present", after: "removed" }];
  return null;
}

export interface Tool {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  parameters: Record<string, unknown>;
  /** Writes wait for approval unless the org is in auto mode. */
  write: boolean;
  run(c: A.OrgCtx, a: Args): Promise<unknown>;
  summary(a: Args): string;
  /** The args as they are stored and audited: no secret values. */
  redact?(a: Args): Args;
  /** What the approver sees of a pending call, built from the sealed arguments; may show the proposed values. */
  pendingView?(c: A.OrgCtx, a: Args): Promise<Args>;
  /** The state a change is proposed against. Execution is refused when it no longer matches. */
  base?(c: A.OrgCtx, a: Args): Promise<Base>;
  /** The change field by field. `before` never holds an existing secret. */
  diff?(c: A.OrgCtx, a: Args): Promise<Change[]>;
}

const str = (d: string) => ({ type: "string", description: d });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

function s(a: Args, k: string, required = true): string {
  const v = a[k];
  if (typeof v === "string" && v !== "") return v;
  if (required) throw invalid({ [k]: "required" });
  return "";
}

const appSlug = (a: Args) => {
  const v = s(a, "app");
  if (!SLUG_RE.test(v)) throw invalid({ app: "pattern" });
  return v;
};

const record = (v: unknown): Args => (v && typeof v === "object" && !Array.isArray(v) ? (v as Args) : {});

async function domainScope(c: A.OrgCtx, slug: string) {
  const app = c.deps.apps ? await c.deps.apps.resolve(c.org.id, slug) : null;
  if (!app) throw notFound();
  authorize(c.sub, "domains.manage", app.projectSlug);
  return app;
}

/** The App's revision: what an edit to it, or its removal, is proposed against. */
const appBase = async (c: A.OrgCtx, slug: string): Promise<Base> => {
  const cur = await A.getApp(c, slug);
  return { key: `app:${slug}:revision`, digest: await sha256Hex(`${cur.etag}|${cur.value.etag}`) };
};

const envBase = async (c: A.OrgCtx, slug: string): Promise<Base> => {
  const app = await A.appFor(c, slug, "app.env.read");
  const env = (await rt(() => c.cli.getEnv(app.id))) ?? {};
  // Names only: which keys exist is what an overwrite or a removal depends on, and names are not secret.
  return { key: `app:${slug}:env-keys`, digest: await sha256Hex(JSON.stringify(Object.keys(env).sort())) };
};

const projectBase = async (c: A.OrgCtx, slug: string): Promise<Base> => {
  const p = await getProject(c.deps, c.org, c.sub, slug);
  return { key: `project:${slug}:revision`, digest: await sha256Hex(String(p.updated_at)) };
};

const deployBase = async (c: A.OrgCtx, slug: string): Promise<Base> => {
  const versions = await A.listVersions(c, slug);
  const latest = versions[0];
  // The live version and the newest build: a push or a deploy since the proposal changes one of them.
  const state = [versions.find((v) => v.live)?.version ?? null, latest?.version ?? 0, latest?.source_digest ?? null];
  return { key: `app:${slug}:deploys`, digest: await sha256Hex(JSON.stringify(state)) };
};

const APP = { app: str("App slug") };

export const TOOLS: Tool[] = [
  {
    name: "list_projects",
    description: "List the Projects the user can see.",
    parameters: obj({}),
    write: false,
    run: (c) => listProjects(c.deps, c.org, c.sub),
    summary: () => "List projects",
  },
  {
    name: "get_project",
    description: "Get one Project and its environments.",
    parameters: obj({ project: str("Project slug") }, ["project"]),
    write: false,
    run: (c, a) => getProject(c.deps, c.org, c.sub, s(a, "project")),
    summary: (a) => `Get project ${String(a.project)}`,
  },
  {
    name: "create_project",
    description: "Create a Project.",
    parameters: obj({ slug: str("Lowercase slug"), name: str("Display name"), environments: { type: "array", items: { type: "string" } } }, ["slug"]),
    write: true,
    run: (c, a) => createProject(c.deps, c.org, c.sub, parseCreate(a)),
    summary: (a) => `Create project ${String(a.slug)}`,
  },
  {
    name: "update_project",
    description: "Rename a Project or replace its complete environment list.",
    parameters: obj({ project: str("Project slug"), name: str("New name"), environments: { type: "array", items: { type: "string" } } }, ["project"]),
    write: true,
    run: (c, a) => {
      const { project, ...patch } = a;
      return updateProject(c.deps, c.org, c.sub, s({ project }, "project"), parsePatch(patch));
    },
    summary: (a) => `Update project ${String(a.project)}`,
    base: (c, a) => projectBase(c, s(a, "project")),
  },
  {
    name: "delete_project",
    description: "Delete a Project.",
    parameters: obj({ project: str("Project slug") }, ["project"]),
    write: true,
    run: async (c, a) => {
      await deleteProject(c.deps, c.org, c.sub, s(a, "project"));
      return { deleted: true };
    },
    summary: (a) => `Delete project ${String(a.project)}`,
  },
  {
    name: "list_apps",
    description: "List Apps, optionally within one Project.",
    parameters: obj({ project: str("Project slug"), environment: str("Environment name") }),
    write: false,
    run: (c, a) => A.listApps(c, s(a, "project", false), s(a, "environment", false)),
    summary: () => "List apps",
  },
  {
    name: "get_app",
    description: "Get one App.",
    parameters: obj(APP, ["app"]),
    write: false,
    run: async (c, a) => {
      const { value, etag } = await A.getApp(c, appSlug(a));
      return A.appView(value, etag, c.deps.config.runtimePublicUrl);
    },
    summary: (a) => `Get app ${String(a.app)}`,
  },
  {
    name: "create_app",
    description: "Create an App from a template.",
    parameters: obj(
      { project: str("Project slug"), environment: str("Environment name"), slug: str("App slug"), template: str("Template, e.g. http"), name: str("Display name") },
      ["project", "environment", "slug", "template"],
    ),
    write: true,
    run: async (c, a) => {
      const slug = s(a, "slug");
      if (!SLUG_RE.test(slug)) throw invalid({ slug: "pattern" });
      const name = s(a, "name", false);
      const { value, etag } = await A.createApp(c, { project: s(a, "project"), environment: s(a, "environment"), slug, template: s(a, "template"), ...(name ? { name } : {}) });
      return A.appView(value, etag, c.deps.config.runtimePublicUrl);
    },
    summary: (a) => `Create app ${String(a.slug)} in ${String(a.project)}/${String(a.environment)}`,
  },
  {
    name: "update_app",
    description: "Update App settings (name, limits and other service fields).",
    parameters: obj({ ...APP, patch: { type: "object", description: "Fields to change" } }, ["app", "patch"]),
    write: true,
    run: async (c, a) => {
      const slug = appSlug(a);
      const cur = await A.getApp(c, slug);
      const svc = await A.updateApp(c, slug, A.toServicePatch(record(a.patch)), A.quoteEtag(cur.etag || cur.value.etag));
      return A.appView(svc, svc.etag, c.deps.config.runtimePublicUrl);
    },
    summary: (a) => `Update app ${String(a.app)}: ${Object.keys(record(a.patch)).join(", ")}`,
    base: (c, a) => appBase(c, appSlug(a)),
    diff: async (c, a) => {
      const { value } = await A.getApp(c, appSlug(a));
      const patch = A.toServicePatch(record(a.patch)) as unknown as Record<string, unknown>;
      const cur = value as unknown as Record<string, unknown>;
      return Object.keys(patch).map((k) => ({ path: k, before: cur[k] ?? null, after: patch[k] ?? null }));
    },
  },
  {
    name: "delete_app",
    description: "Delete an App.",
    parameters: obj(APP, ["app"]),
    write: true,
    run: async (c, a) => {
      await A.deleteApp(c, appSlug(a));
      return { deleted: true };
    },
    summary: (a) => `Delete app ${String(a.app)}`,
    base: (c, a) => appBase(c, appSlug(a)),
  },
  {
    name: "list_env_vars",
    description: "List the names of an App's environment variables. Values are not shown.",
    parameters: obj(APP, ["app"]),
    write: false,
    run: async (c, a) => {
      const app = await A.appFor(c, appSlug(a), "app.env.read");
      return { names: Object.keys((await rt(() => c.cli.getEnv(app.id))) ?? {}).sort() };
    },
    summary: (a) => `List env vars of ${String(a.app)}`,
  },
  {
    name: "set_env_vars",
    description: "Set and/or remove environment variables of an App. `set` maps name to value; `unset` lists names to remove.",
    parameters: obj({ ...APP, set: { type: "object", additionalProperties: { type: "string" } }, unset: { type: "array", items: { type: "string" } } }, ["app"]),
    write: true,
    run: async (c, a) => {
      const set = record(a.set);
      const unset = Array.isArray(a.unset) ? a.unset : [];
      const bad = [...Object.entries(set).filter(([, v]) => typeof v !== "string").map(([k]) => `set.${k}`), ...unset.filter((k) => typeof k !== "string").map(() => "unset")];
      if (bad.length) throw invalid(Object.fromEntries(bad.map((k) => [k, "not_string"])));
      const app = await A.appFor(c, appSlug(a), "app.env.write");
      const cur = (await rt(() => c.cli.getEnv(app.id))) ?? {};
      const drop = new Set(unset as string[]);
      const next = Object.fromEntries(Object.entries({ ...cur, ...(set as Record<string, string>) }).filter(([k]) => !drop.has(k)));
      return { names: Object.keys((await rt(() => c.cli.putEnv(app.id, next))) ?? {}).sort() };
    },
    summary: (a) => `Env of ${String(a.app)}: set ${Object.keys(record(a.set)).join(", ") || "-"}; unset ${(Array.isArray(a.unset) ? a.unset : []).join(", ") || "-"}`,
    redact: (a) => ({ ...a, set: Object.fromEntries(Object.keys(record(a.set)).map((k) => [k, "***"])) }),
    // The approver sees the values the proposer asked to set (never existing ones) and which keys would be overwritten.
    pendingView: async (c, a) => {
      const app = await A.appFor(c, appSlug(a), "app.env.write");
      const cur = (await rt(() => c.cli.getEnv(app.id))) ?? {};
      const set = record(a.set);
      return { ...a, set, overwrites: Object.keys(set).filter((k) => Object.hasOwn(cur, k)).sort() };
    },
    base: (c, a) => envBase(c, appSlug(a)),
    // Names and the proposed values only: which keys exist now, never what they hold.
    diff: async (c, a) => {
      const app = await A.appFor(c, appSlug(a), "app.env.read");
      const cur = (await rt(() => c.cli.getEnv(app.id))) ?? {};
      const unset = (Array.isArray(a.unset) ? a.unset : []).map(String);
      return [
        ...Object.entries(record(a.set)).map(([k, v]) => ({ path: k, before: Object.hasOwn(cur, k) ? "set" : "not set", after: v, secret: true })),
        ...unset.map((k) => ({ path: k, before: Object.hasOwn(cur, k) ? "set" : "not set", after: "not set" })),
      ];
    },
  },
  {
    name: "list_domains",
    description: "List an App's custom domains.",
    parameters: obj(APP, ["app"]),
    write: false,
    run: async (c, a) => {
      const app = await domainScope(c, appSlug(a));
      return (await listDomains(c.deps.storage.db, app.serviceId)).map((d) => viewOf(c.deps, d));
    },
    summary: (a) => `List domains of ${String(a.app)}`,
  },
  {
    name: "add_domain",
    description: "Add a custom domain to an App.",
    parameters: obj({ ...APP, host: str("Domain name") }, ["app", "host"]),
    write: true,
    run: async (c, a) => {
      const app = await domainScope(c, appSlug(a));
      return viewOf(c.deps, await addDomain(c.deps, { orgId: c.org.id, app, host: s(a, "host"), actor: c.actor }));
    },
    summary: (a) => `Add domain ${String(a.host)} to ${String(a.app)}`,
  },
  {
    name: "remove_domain",
    description: "Remove a custom domain from an App.",
    parameters: obj({ ...APP, host: str("Domain name") }, ["app", "host"]),
    write: true,
    run: async (c, a) => {
      const app = await domainScope(c, appSlug(a));
      const host = s(a, "host").toLowerCase();
      const d = (await listDomains(c.deps.storage.db, app.serviceId)).find((x) => x.host === host);
      if (!d) throw notFound();
      await removeDomain(c.deps, d, c.actor);
      return { removed: true };
    },
    summary: (a) => `Remove domain ${String(a.host)} from ${String(a.app)}`,
  },
  {
    name: "get_git_link",
    description: "Show an App's Git repository link and recent deliveries.",
    parameters: obj(APP, ["app"]),
    write: false,
    run: (c, a) => getLink(c, appSlug(a)),
    summary: (a) => `Get git link of ${String(a.app)}`,
  },
  {
    name: "link_git",
    description: "Link an App to a repository through a GitHub App installation (installation_id, repo, branch).",
    parameters: obj(
      { ...APP, installation_id: { type: "string" }, provider: str("github, gitlab or gitea"), base_url: str("Git host origin"), repo: str("owner/name"), branch: str("Branch"), subdir: str("Sub directory"), auto_promote: { type: "boolean" } },
      ["app", "repo", "branch"],
    ),
    write: true,
    run: async (c, a) => {
      const body = omit(a, "app");
      const out = await createLink(c, appSlug(a), { provider: "github", base_url: "https://github.com", ...body });
      const safe = omit(out as Args, "hook_secret");
      return safe;
    },
    summary: (a) => `Link ${String(a.app)} to ${String(a.repo)}@${String(a.branch)}`,
  },
  {
    name: "update_git_link",
    description: "Change an App's Git link (branch, auto_promote, paused, subdir, previews).",
    parameters: obj({ ...APP, patch: { type: "object" } }, ["app", "patch"]),
    write: true,
    run: (c, a) => updateLink(c, appSlug(a), record(a.patch)),
    summary: (a) => `Update git link of ${String(a.app)}: ${Object.keys(record(a.patch)).join(", ")}`,
  },
  {
    name: "unlink_git",
    description: "Remove an App's Git link.",
    parameters: obj(APP, ["app"]),
    write: true,
    run: async (c, a) => {
      await deleteLink(c, appSlug(a));
      return { unlinked: true };
    },
    summary: (a) => `Unlink git from ${String(a.app)}`,
  },
  {
    name: "trigger_deploy",
    description: "Start a deploy of an App. An App linked to a Git repository deploys the head of its linked branch; otherwise a public https source archive URL is required (optionally with sha, ref or scratch branch).",
    parameters: obj({ ...APP, url: str("https URL of the source archive (not needed for a Git-linked App)"), sha: str("Commit sha"), ref: str("refs/heads/..."), branch: str("Scratch branch name") }, ["app"]),
    write: true,
    run: async (c, a) => {
      const app = await A.appFor(c, appSlug(a), "app.deploy");
      const linked = await deployLinkedHead(c.deps, c.org.id, app.id);
      if (linked) return linked;
      if (typeof a.url !== "string") throw invalid({ url: "required" });
      const body = omit(a, "app");
      const { host, target, ...out } = await deploy(c, appSlug(a), body);
      return { ...out, host, target };
    },
    summary: (a) => (typeof a.url === "string" ? `Deploy ${String(a.app)} from ${String(a.url)}` : `Deploy ${String(a.app)} (linked branch head, or archive URL)`),
    base: (c, a) => deployBase(c, appSlug(a)),
    diff: async (c, a) => {
      const live = (await A.listVersions(c, appSlug(a))).find((v) => v.live)?.version ?? null;
      return [{ path: "live_version", before: live, after: typeof a.url === "string" ? "a new version built from the archive" : "a new version built from the linked branch head" }];
    },
    // The query of a signed URL is a credential.
    redact: (a) => {
      try {
        const u = new URL(String(a.url));
        return { ...a, url: `${u.origin}${u.pathname}` };
      } catch {
        return { ...a, url: "" };
      }
    },
  },
  {
    name: "list_deployments",
    description: "List an App's versions (deployments), newest first.",
    parameters: obj(APP, ["app"]),
    write: false,
    run: async (c, a) => (await A.listVersions(c, appSlug(a))).slice(0, 20),
    summary: (a) => `List deployments of ${String(a.app)}`,
  },
  {
    name: "get_logs",
    description: "Read recent runtime logs of an App, or the build logs of one version.",
    parameters: obj({ ...APP, version: { type: "integer", description: "Version for build logs" }, level: { type: "string", enum: ["debug", "info", "warn", "error"] } }, ["app"]),
    write: false,
    run: async (c, a) => {
      const slug = appSlug(a);
      if (typeof a.version === "number" && Number.isInteger(a.version) && a.version > 0) return (await A.buildLogs(c, slug, a.version)).slice(-100);
      const app = await A.appFor(c, slug, "app.logs.read");
      const level = ["debug", "info", "warn", "error"].includes(String(a.level)) ? (a.level as "debug" | "info" | "warn" | "error") : undefined;
      const page = await rt(() => c.cli.logs(app.id, { limit: 100, ...(level ? { level } : {}) }));
      return (page.items ?? []).map(A.logLine);
    },
    summary: (a) => `Read logs of ${String(a.app)}`,
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
