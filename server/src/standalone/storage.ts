// Storage for the standalone console: one SQLite file through node:sqlite (Node >= 22.13), the same dialect
// as the runtime's std:sql. KV (with TTL) and the scheduler lease live in the same file, in tables of their
// own, so a backup of the data directory is the whole console state (except the seal key, kept apart).
//
// node:sqlite is synchronous and has one connection: statements are atomic, but an interactive transaction
// spans awaits. Every operation therefore runs through one async queue; code running inside a transaction
// (tracked with AsyncLocalStorage) bypasses the queue so it cannot deadlock on itself.

import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import type { Db, Kv, Row, SqlArg, Storage, Tx } from "../storage/types.ts";

export interface SqliteStorage extends Storage {
  /** Takes or renews lease `name` for `holder` until now + ttlMs; false while another holder has it. */
  lease(name: string, holder: string, ttlMs: number): Promise<boolean>;
  /** Drops expired KV entries. */
  purgeKv(): Promise<number>;
  close(): void;
}

export function sqliteStorage(path: string, now: () => number = Date.now): SqliteStorage {
  const sq = new DatabaseSync(path);
  sq.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  sq.exec(`CREATE TABLE IF NOT EXISTS standalone_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER);
    CREATE TABLE IF NOT EXISTS standalone_leases (name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL);`);

  const inTx = new AsyncLocalStorage<true>();
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => T | Promise<T>): Promise<T> => {
    if (inTx.getStore()) return Promise.resolve().then(fn);
    const run = queue.then(() => inTx.run(true, fn));
    queue = run.catch(() => undefined);
    return run;
  };

  const norm = (a: SqlArg[] = []) => a.map((v) => (typeof v === "boolean" ? Number(v) : v));
  const all = <T extends Row>(q: string, a?: SqlArg[]) => sq.prepare(q).all(...norm(a)) as T[];
  const run = (q: string, a?: SqlArg[]) => {
    const r = sq.prepare(q).run(...norm(a));
    return { changes: Number(r.changes), lastId: r.lastInsertRowid };
  };
  const inside: Tx = { all: async (q, a) => all(q, a), run: async (q, a) => run(q, a) };
  const atomically = async <T>(fn: () => Promise<T>): Promise<T> => {
    sq.exec("BEGIN IMMEDIATE");
    try {
      const v = await fn();
      sq.exec("COMMIT");
      return v;
    } catch (e) {
      sq.exec("ROLLBACK");
      throw e;
    }
  };

  const db: Db = {
    all: (q, a) => exclusive(() => all(q, a)),
    run: (q, a) => exclusive(() => run(q, a)),
    first: <T extends Row>(q: string, a?: SqlArg[]) => exclusive(() => all<T>(q, a)[0] ?? null),
    batch: (stmts) => exclusive(() => atomically(async () => void stmts.forEach((s) => run(s.sql, s.args)))),
    tx: (fn) => exclusive(() => atomically(() => fn(inside))),
  };

  const live = (k: string) => all<{ v: string; exp: number | null }>("SELECT v, exp FROM standalone_kv WHERE k = ? AND (exp IS NULL OR exp > ?)", [k, now()])[0];
  const expiry = (o?: { ttlSeconds?: number }) => (o?.ttlSeconds ? now() + o.ttlSeconds * 1000 : null);
  const put = (k: string, v: unknown, exp: number | null) =>
    run("INSERT INTO standalone_kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp", [k, JSON.stringify(v), exp]);
  const kv: Kv = {
    get: <T>(k: string) => exclusive(() => {
      const e = live(k);
      return e ? (JSON.parse(e.v) as T) : null;
    }),
    set: (k, v, o) => exclusive(() => void put(k, v, expiry(o))),
    delete: (k) => exclusive(() => {
      const had = !!live(k);
      run("DELETE FROM standalone_kv WHERE k = ?", [k]);
      return had;
    }),
    incr: (k, d = 1, o) => exclusive(() => atomically(async () => {
      const e = live(k);
      const n = (e ? Number(JSON.parse(e.v)) : 0) + d;
      put(k, n, e ? e.exp : expiry(o));
      return n;
    })),
  };

  return {
    db,
    kv,
    lease: (name, holder, ttlMs) => exclusive(() => {
      const t = now();
      const r = run(
        `INSERT INTO standalone_leases (name, holder, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
         WHERE standalone_leases.expires_at <= ? OR standalone_leases.holder = excluded.holder`,
        [name, holder, t + ttlMs, t],
      );
      return r.changes > 0;
    }),
    purgeKv: () => exclusive(() => run("DELETE FROM standalone_kv WHERE exp IS NOT NULL AND exp <= ?", [now()]).changes),
    close: () => sq.close(),
  };
}
