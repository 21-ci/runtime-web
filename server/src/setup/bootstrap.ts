// First-boot bootstrap: RTWEB_BOOTSTRAP_FILE (written by install.sh, mode 0600) seeds the first instance admin, extra
// users, one org and instance settings. It runs only while no user exists, once (settings "bootstrap.applied"),
// and the file is removed afterwards. Passwords are never logged.

import type { Deps } from "../app.ts";
import { dbOf, hasherOf, normalizeEmail } from "../auth/types.ts";
import { passwordProblem } from "../auth/password.ts";
import { newId } from "../crypto/random.ts";
import { auditStmt } from "../audit/audit.ts";
import { ORG_ROLES } from "../authz/policy.ts";
import { createOrg } from "../orgs/orgs.ts";
import { tempPassword } from "../users/users.ts";

export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootstrapError";
  }
}

export interface BootstrapIo {
  /** UTF-8 contents of a file. */
  read(path: string): Promise<string>;
  /** Deletes the bootstrap file after success (best effort). */
  remove(path: string): Promise<void>;
  /** Stores generated user passwords (mode 0600) somewhere writable and returns where, for the log line. */
  writeSecret?(content: string): Promise<string>;
  log?(msg: string): void;
}

export type BootstrapDeps = Pick<Deps, "storage" | "now" | "hasher" | "config" | "rtctl">;
export type BootstrapResult = "applied" | "skipped";

const APPLIED_KEY = "bootstrap.applied";
const LEVELS = ["low", "medium", "high"] as const;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const UPSERT = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

interface Plan {
  admin: { email: string; password: string };
  users: { email: string; role: string; password: string | null }[];
  org: { slug: string; name: string } | null;
  settings: { vuln_scan_enabled?: boolean; update_check_enabled?: boolean; auto_lock?: { enabled: boolean; level: string } };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function email(v: unknown, what: string): string {
  const e = typeof v === "string" ? normalizeEmail(v) : "";
  if (!/^[^\s@]+@[^\s@]+$/.test(e) || e.length > 254) throw new BootstrapError(`${what}: invalid email`);
  return e;
}

async function parse(raw: string, io: BootstrapIo): Promise<Plan> {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new BootstrapError("bootstrap file is not valid JSON");
  }
  if (!isObj(j)) throw new BootstrapError("bootstrap file must be a JSON object");
  const a = j.admin;
  if (!isObj(a)) throw new BootstrapError("admin: required");
  let password = typeof a.password === "string" ? a.password : "";
  if (a.password !== undefined && a.password_file !== undefined) throw new BootstrapError("admin: give password or password_file, not both");
  if (typeof a.password_file === "string") {
    try {
      password = (await io.read(a.password_file)).replace(/\r?\n$/, "");
    } catch {
      throw new BootstrapError("admin.password_file: cannot read");
    }
  }
  const problem = passwordProblem(password);
  if (problem) throw new BootstrapError(`admin.password: ${problem}`);
  const adminEmail = email(a.email, "admin");

  const users: Plan["users"] = [];
  if (j.users !== undefined && !Array.isArray(j.users)) throw new BootstrapError("users: must be an array");
  const seen = new Set([adminEmail]);
  for (const [i, u] of (j.users ?? []).entries() as Iterable<[number, unknown]>) {
    if (!isObj(u)) throw new BootstrapError(`users[${i}]: must be an object`);
    const e = email(u.email, `users[${i}]`);
    if (seen.has(e)) throw new BootstrapError(`users[${i}]: duplicate email`);
    seen.add(e);
    const role = u.role === undefined ? "member" : u.role;
    if (role !== "admin" && role !== "owner" && role !== "member") throw new BootstrapError(`users[${i}].role: must be one of ${ORG_ROLES.join(", ")}`);
    if (u.password !== undefined) {
      const p = passwordProblem(u.password);
      if (p) throw new BootstrapError(`users[${i}].password: ${p}`);
    }
    users.push({ email: e, role, password: typeof u.password === "string" ? u.password : null });
  }

  let org: Plan["org"] = null;
  if (j.org !== undefined) {
    const o = j.org;
    if (!isObj(o)) throw new BootstrapError("org: must be an object");
    const slug = typeof o.slug === "string" ? o.slug.trim().toLowerCase() : "";
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!SLUG_RE.test(slug)) throw new BootstrapError("org.slug: invalid");
    if (!name || [...name].length > 200) throw new BootstrapError("org.name: invalid");
    org = { slug, name };
  }
  if (!org && users.length) throw new BootstrapError("users: need an org to give them a role");

  const settings: Plan["settings"] = {};
  if (j.settings !== undefined) {
    const s = j.settings;
    if (!isObj(s)) throw new BootstrapError("settings: must be an object");
    for (const k of ["vuln_scan_enabled", "update_check_enabled"] as const) {
      if (s[k] !== undefined) {
        if (typeof s[k] !== "boolean") throw new BootstrapError(`settings.${k}: must be boolean`);
        settings[k] = s[k] as boolean;
      }
    }
    if (s.auto_lock !== undefined) {
      const l = s.auto_lock;
      if (!isObj(l) || typeof l.enabled !== "boolean" || !(LEVELS as readonly unknown[]).includes(l.level)) {
        throw new BootstrapError("settings.auto_lock: need {enabled: boolean, level: low|medium|high}");
      }
      settings.auto_lock = { enabled: l.enabled, level: l.level as string };
    }
  }
  return { admin: { email: adminEmail, password }, users, org, settings };
}

/**
 * Applies the bootstrap file at `path` when no user exists and it was not applied before. Returns "skipped" (no
 * change, file untouched) otherwise. A malformed file throws BootstrapError before anything is written.
 */
export async function applyBootstrap(deps: BootstrapDeps, path: string, io: BootstrapIo): Promise<BootstrapResult> {
  const db = await dbOf(deps);
  const done = await db.first("SELECT 1 AS x FROM settings WHERE key = ?", [APPLIED_KEY]);
  const users = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users");
  if (done || Number(users?.n ?? 0) > 0) {
    await removeFile(path, io);
    return "skipped";
  }

  let raw: string;
  try {
    raw = await io.read(path);
  } catch {
    throw new BootstrapError(`bootstrap file ${path}: cannot read`);
  }
  const plan = await parse(raw, io);
  const hasher = hasherOf(deps);
  const now = deps.now();
  const generated: string[] = [];
  const rows: { id: string; email: string; role: string; admin: boolean; hash: string; must: boolean }[] = [];
  const mk = async (e: string, role: string, admin: boolean, pw: string | null) => {
    const password = pw ?? tempPassword();
    if (pw === null) generated.push(`${e}\t${password}`);
    rows.push({ id: newId("usr_", now), email: e, role, admin, hash: await hasher.hash(password), must: pw === null });
  };
  await mk(plan.admin.email, "owner", true, plan.admin.password);
  for (const u of plan.users) await mk(u.email, u.role, false, u.password);
  if (generated.length && !io.writeSecret) throw new BootstrapError("users without password need a place to write generated passwords");

  const [first, ...rest] = rows;
  if (!first) throw new BootstrapError("no admin row");
  const claimed = await db.run(
    `INSERT INTO users (id, email, name, pw_hash, must_change, instance_admin, disabled, created_at, updated_at)
     SELECT ?, ?, ?, ?, 0, 1, 0, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)`,
    [first.id, first.email, "Admin", first.hash, now, now],
  );
  if (claimed.changes === 0) {
    await removeFile(path, io);
    return "skipped";
  }
    await db.batch([
    ...rest.map((r) => ({
      sql: "INSERT INTO users (id, email, name, pw_hash, must_change, instance_admin, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)",
      args: [r.id, r.email, r.email.split("@")[0] as string, r.hash, r.must ? 1 : 0, now, now],
    })),
    ...(plan.settings.vuln_scan_enabled !== undefined ? [{ sql: UPSERT, args: ["security.vuln_scan_enabled", String(plan.settings.vuln_scan_enabled)] }] : []),
    ...(plan.settings.update_check_enabled !== undefined ? [{ sql: UPSERT, args: ["updates.enabled", String(plan.settings.update_check_enabled)] }] : []),
    ...(plan.settings.auto_lock ? [{ sql: UPSERT, args: ["security.auto_lock_default", JSON.stringify(plan.settings.auto_lock)] }] : []),
    auditStmt(now, { actor: { userId: null }, orgId: null, action: "bootstrap.apply", detail: { users: rows.length, org: plan.org?.slug ?? null } }),
  ]);

  if (plan.org) {
    const org = await createOrg(deps, { userId: first.id }, { slug: plan.org.slug, name: plan.org.name, ownerUserId: first.id });
    const extra = rest.map((r) => ({
      sql: "INSERT INTO members (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
      args: [org.id, r.id, r.role, now],
    }));
    if (extra.length) await db.batch(extra);
  }
  await db.run(UPSERT, [APPLIED_KEY, String(now)]);
  const credentials = generated.length ? (await io.writeSecret?.(`${generated.join("\n")}\n`)) ?? "" : "";
  await removeFile(path, io);
  io.log?.(`bootstrap applied: ${rows.length} user(s)${plan.org ? `, org ${plan.org.slug}` : ""}${generated.length ? `, generated passwords in ${credentials}` : ""}`);
  return "applied";
}

/** Removes the bootstrap file (it holds secrets); a failure is logged without any file content. */
async function removeFile(path: string, io: BootstrapIo): Promise<void> {
  try {
    await io.remove(path);
  } catch (e) {
    io.log?.(`bootstrap file ${path} could not be removed (${e instanceof Error ? e.name : "error"}); delete it manually`);
  }
}
