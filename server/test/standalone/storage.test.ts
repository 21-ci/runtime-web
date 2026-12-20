import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sqliteStorage } from "../../src/standalone/storage.ts";
import { diskAssets, diskBlobs } from "../../src/standalone/files.ts";

const tmp = () => mkdtemp(join(tmpdir(), "sa-"));

describe("sqliteStorage", () => {
  const open = async (now = () => 1000) => sqliteStorage(join(await tmp(), "c.db"), now);

  it("runs sql, batches and transactions with rollback", async () => {
    const s = await open();
    await s.db.run("CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT, f INTEGER)");
    const r = await s.db.run("INSERT INTO t (n, f) VALUES (?, ?)", ["a", true]);
    expect(r.changes).toBe(1);
    await s.db.batch([{ sql: "INSERT INTO t (n) VALUES (?)", args: ["b"] }, { sql: "INSERT INTO t (n) VALUES (?)", args: ["c"] }]);
    expect((await s.db.all("SELECT n FROM t ORDER BY id")).map((x) => x.n)).toEqual(["a", "b", "c"]);
    expect((await s.db.first("SELECT f FROM t WHERE n = ?", ["a"]))?.f).toBe(1);
    expect(await s.db.first("SELECT f FROM t WHERE n = ?", ["zzz"])).toBeNull();
    await expect(s.db.tx(async (tx) => {
      await tx.run("INSERT INTO t (n) VALUES ('d')");
      expect((await tx.all("SELECT n FROM t")).length).toBe(4);
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect((await s.db.all("SELECT n FROM t")).length).toBe(3);
    await s.db.tx(async (tx) => void (await tx.run("INSERT INTO t (n) VALUES ('e')")));
    expect((await s.db.all("SELECT n FROM t")).length).toBe(4);
    s.close();
  });

  it("kv supports ttl, delete and incr", async () => {
    let t = 1000;
    const s = await open(() => t);
    await s.kv.set("k", { a: 1 });
    expect(await s.kv.get("k")).toEqual({ a: 1 });
    await s.kv.set("e", 1, { ttlSeconds: 2 });
    t += 3000;
    expect(await s.kv.get("e")).toBeNull();
    expect(await s.kv.delete("e")).toBe(false);
    expect(await s.kv.delete("k")).toBe(true);
    expect(await s.kv.incr("n")).toBe(1);
    expect(await s.kv.incr("n", 4)).toBe(5);
    await s.kv.incr("w", 1, { ttlSeconds: 1 });
    t += 2000;
    expect(await s.kv.get("w")).toBeNull();
    expect(await s.purgeKv()).toBeGreaterThanOrEqual(1);
    s.close();
  });

  it("leases are exclusive until expiry and renewable by the holder", async () => {
    let t = 1000;
    const s = await open(() => t);
    expect(await s.lease("x", "a", 100)).toBe(true);
    expect(await s.lease("x", "b", 100)).toBe(false);
    expect(await s.lease("x", "a", 100)).toBe(true);
    t += 200;
    expect(await s.lease("x", "b", 100)).toBe(true);
    s.close();
  });
});

describe("diskBlobs", () => {
  it("stores, heads, streams and rejects bad keys", async () => {
    const b = diskBlobs(await tmp());
    expect(await b.get("a/b.txt")).toBeNull();
    await b.put("a/b.txt", "hello");
    await b.put("a/c.bin", new Uint8Array([1, 2, 3]));
    await b.put("a/d.bin", new Blob(["xyz"]).stream());
    expect(await b.head("a/b.txt")).toEqual({ size: 5 });
    expect(await b.head("a")).toBeNull();
    const g = await b.get("a/d.bin");
    expect(g?.size).toBe(3);
    expect(await new Response(g?.body).text()).toBe("xyz");
    await expect(b.put("../x", "n")).rejects.toThrow(/bad key/);
    await expect(b.put("a/../x", "n")).rejects.toThrow(/bad key/);
  });
});

describe("diskAssets", () => {
  it("indexes a dist dir with types, etags and lazy loads", async () => {
    const d = await tmp();
    await mkdir(join(d, "assets"));
    await writeFile(join(d, "index.html"), "<html></html>");
    await writeFile(join(d, "assets", "a.js"), "x=1");
    await writeFile(join(d, "assets", "i.png"), Buffer.from([1, 2, 3]));
    await writeFile(join(d, "assets", "z.unknown"), "q");
    const m = await diskAssets(d);
    expect(Object.keys(m).sort()).toEqual(["/assets/a.js", "/assets/i.png", "/assets/z.unknown", "/index.html"]);
    const a = (k: string) => {
      const v = m[k];
      if (!v || !("enc" in v)) throw new Error(`no text/b64 asset ${k}`);
      return v;
    };
    expect(a("/assets/a.js").type).toMatch(/javascript/);
    expect(a("/assets/a.js").enc).toBe("text");
    expect((await a("/assets/a.js").load()).default).toBe("x=1");
    expect(a("/assets/i.png").enc).toBe("b64");
    expect((await a("/assets/i.png").load()).default).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    expect(a("/assets/z.unknown").type).toBe("application/octet-stream");
    expect(a("/index.html").etag).toMatch(/^"[0-9a-f]{32}"$/);
  });
  it("requires index.html", async () => {
    const d = await tmp();
    await writeFile(join(d, "a.txt"), "x");
    await expect(diskAssets(d)).rejects.toThrow(/index.html missing/);
    void readFile;
  });
});
