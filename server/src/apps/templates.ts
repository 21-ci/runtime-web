// Starter sources uploaded as version 1.
// Guest code uses std:* modules only; {{SLUG}} is replaced by the app slug.

export const TEMPLATES: Record<string, string> = {
  "http": `// HTTP handler: every request to /s/<app>/ lands here.
export default {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    return Response.json({ hello: "world", path: url.pathname });
  },
};
`,
  "cron": `// Scheduled job: add a schedule (cron or every N seconds) in the app's Schedules tab.
import { kv } from "std:kv";

export default {
  async scheduled(_event: unknown): Promise<void> {
    await kv.set("last_run", String(Date.now()));
  },
  async fetch(_req: Request): Promise<Response> {
    return Response.json({ last_run: await kv.get("last_run") });
  },
};
`,
  "queue": `// Queue consumer: POST a JSON body to enqueue it; queue() receives batches.
import { enqueue } from "std:queue";

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method !== "POST") return Response.json({ ok: true });
    await enqueue("{{SLUG}}", await req.json()); // this app's own queue
    return Response.json({ queued: true }, { status: 202 });
  },
  async queue(batch: { messages: { body: unknown }[] }): Promise<void> {
    for (const m of batch.messages) console.log("message", JSON.stringify(m.body));
  },
};
`,
  "sqlite-crud": `// SQLite CRUD API: GET /items, POST /items {"name": "..."}, DELETE /items/<id>.
import { Database } from "std:sqlite";

const db = new Database();
db.run("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");

export default {
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname.replace(/\\/+$/, "");
    const id = Number(path.split("/").pop());
    if ((path === "" || path.endsWith("/{{SLUG}}")) && req.method === "GET") {
      return Response.json({ app: "{{SLUG}}", try: ["GET /items", "POST /items", "DELETE /items/<id>"] });
    }
    if (path.endsWith("/items") && req.method === "GET") {
      return Response.json(db.query("SELECT id, name FROM items ORDER BY id").all());
    }
    if (path.endsWith("/items") && req.method === "POST") {
      const { name } = await req.json();
      db.query("INSERT INTO items (name) VALUES (?)").run(String(name));
      return Response.json({ ok: true }, { status: 201 });
    }
    if (req.method === "DELETE" && Number.isInteger(id)) {
      db.query("DELETE FROM items WHERE id = ?").run(id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
`,
  "website": `// Website: one HTML page, with a JSON health check at /health.
// Every save in the Code tab is a new version; Deploy makes it live.
const page = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="utf-8" />',
  '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
  '  <title>{{SLUG}}</title>',
  '  <style>',
  '    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0b0c; color: #f5f5f4; font-family: system-ui, sans-serif; }',
  '    main { max-width: 36rem; padding: 2rem; }',
  '    h1 { font-size: 2rem; letter-spacing: -0.02em; margin: 0 0 0.75rem; }',
  '    p { color: #a3a3a3; line-height: 1.6; }',
  '    code { color: #5b9bff; }',
  '  </style>',
  '</head>',
  '<body>',
  '  <main>',
  '    <h1>{{SLUG}} is running</h1>',
  '    <p>Edit this page in the Code tab, then deploy the new version.</p>',
  '    <p><code>GET /health</code> answers <code>{"ok": true}</code>.</p>',
  '  </main>',
  '</body>',
  '</html>',
].join("\\n");

export default {
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname.replace(/\\/+$/, "");
    if (path.endsWith("/health")) return Response.json({ ok: true, app: "{{SLUG}}" });
    return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};
`,
  "shortener": `// Link shortener: POST /shorten {"url": "https://..."} answers {"code": "..."}; GET /s/<code> redirects.
import { kv } from "std:kv";

const PREFIX = "link.";

async function codeFor(url: string): Promise<string> {
  // Six base-36 characters; a collision is retried a few times.
  for (let i = 0; i < 5; i++) {
    const code = Math.random().toString(36).slice(2, 8);
    if ((await kv.get(PREFIX + code)) == null) {
      await kv.set(PREFIX + code, url);
      return code;
    }
  }
  throw new Error("no_free_code");
}

export default {
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname.replace(/\\/+$/, "");
    if (path.endsWith("/shorten") && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const target = String((body as { url?: unknown }).url ?? "");
      if (!target.startsWith("http://") && !target.startsWith("https://")) {
        return Response.json({ error: "invalid_url" }, { status: 400 });
      }
      return Response.json({ code: await codeFor(target) }, { status: 201 });
    }
    const code = path.slice(path.lastIndexOf("/") + 1);
    if (path.includes("/s/") && /^[a-z0-9]{4,12}$/.test(code)) {
      const target = await kv.get(PREFIX + code);
      if (typeof target !== "string") return Response.json({ error: "not_found" }, { status: 404 });
      return new Response(null, { status: 302, headers: { location: target } });
    }
    return Response.json({ app: "{{SLUG}}", usage: ['POST /shorten {"url": "https://example.com"}', "GET /s/<code>"] });
  },
};
`,
  "rest-api": `// REST API: a "notes" resource with list, create, read, update and delete; JSON errors; CORS.
import { Database } from "std:sqlite";

const db = new Database();
db.run("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });
const fail = (error: string, status: number) => json({ error }, status);

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const path = new URL(req.url).pathname.replace(/\\/+$/, "");
    if (!path.endsWith("/notes")) return fail("not_found", 404);
    // The id goes into the SQL text, so it is accepted only as a whole number.
    const id = Number(new URL(req.url).searchParams.get("id"));
    const one = (columns: string) => db.query("SELECT " + columns + " FROM notes WHERE id = " + id).all();
    try {
      if (req.method === "GET") {
        if (Number.isInteger(id)) return json(one("id, title, body, created_at, updated_at")[0] ?? { error: "not_found" });
        return json(db.query("SELECT id, title, updated_at FROM notes ORDER BY updated_at DESC").all());
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as { title?: unknown; body?: unknown };
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!title) return fail("title_required", 400);
        const now = Date.now();
        db.query("INSERT INTO notes (title, body, created_at, updated_at) VALUES (?, ?, ?, ?)").run(title, String(body.body ?? ""), now, now);
        return json({ id: db.query("SELECT last_insert_rowid() AS id").all()[0].id }, 201);
      }
      if (!Number.isInteger(id)) return fail("id_required", 400);
      if (req.method === "PATCH") {
        const current = one("title, body")[0] as { title: string; body: string } | undefined;
        if (!current) return fail("not_found", 404);
        const body = (await req.json().catch(() => ({}))) as { title?: unknown; body?: unknown };
        const title = typeof body.title === "string" ? body.title.trim() : current.title;
        if (!title) return fail("title_required", 400);
        db.query("UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = " + id).run(title, typeof body.body === "string" ? body.body : current.body, Date.now());
        return json({ ok: true });
      }
      if (req.method === "DELETE") {
        db.query("DELETE FROM notes WHERE id = " + id).run();
        return new Response(null, { status: 204, headers: CORS });
      }
      return fail("method_not_allowed", 405);
    } catch (error) {
      console.error(String(error));
      return fail("internal_error", 500);
    }
  },
};
`,
  "kv-counter": `// KV counter: GET / reads the count, POST / adds one (atomic, survives restarts), DELETE / resets.
import { kv } from "std:kv";

const KEY = "counter";

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method === "POST") return Response.json({ app: "{{SLUG}}", count: await kv.incr(KEY, 1) });
    if (req.method === "DELETE") {
      await kv.delete(KEY);
      return Response.json({ app: "{{SLUG}}", count: 0 });
    }
    return Response.json({ app: "{{SLUG}}", count: (await kv.get<number>(KEY)) ?? 0 });
  },
};
`,
  "telegram-webhook": `// Telegram bot webhook: answers every text message with an echo.
// Secrets (Env tab): TELEGRAM_BOT_TOKEN from @BotFather, TELEGRAM_WEBHOOK_SECRET (1-256 of A-Z a-z 0-9 _ -).
// Register it once: https://api.telegram.org/bot<TOKEN>/setWebhook?url=<this app's URL>&secret_token=<SECRET>
// Calls to api.telegram.org need it in this app's egress allowlist (Settings, Egress).
import { secrets } from "std:secrets";

interface Update {
  message?: { chat: { id: number }; text?: string };
}

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method !== "POST") return Response.json({ app: "{{SLUG}}", webhook: "POST Telegram updates here" });
    const expected = secrets.get("TELEGRAM_WEBHOOK_SECRET");
    if (!expected || req.headers.get("x-telegram-bot-api-secret-token") !== expected) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const token = secrets.get("TELEGRAM_BOT_TOKEN");
    if (!token) return Response.json({ error: "TELEGRAM_BOT_TOKEN is not set" }, { status: 503 });
    const update = (await req.json().catch(() => ({}))) as Update;
    const text = update.message?.text;
    if (update.message && text) {
      const res = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: update.message.chat.id, text: "You said: " + text }),
      });
      if (!res.ok) console.error("sendMessage failed", res.status);
    }
    // Telegram retries on anything but 200, so acknowledge even when there was nothing to say.
    return Response.json({ ok: true });
  },
};
`,
};

/** JS sources compiled to a component on save; the sample's fetch-event contract, not the Deno one. */
export const WASM_JS_TEMPLATES: Record<string, string> = {
  "wasm-js-hello": `// JS handler compiled to a WebAssembly component when you save (wasi:http/incoming-handler).
// Not the Deno contract: no export default, no std:* imports, no Deno.* APIs.
// Listen for the service-worker style "fetch" event and answer with event.respondWith().
addEventListener("fetch", (event) => {
  event.respondWith(handle(event.request));
});

async function handle(request) {
  const url = new URL(request.url);
  const name = url.searchParams.get("name") || "WASM";
  return new Response(
    JSON.stringify({ message: "Hello from {{SLUG}}, " + name + "!", method: request.method, path: url.pathname }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
`,
  "wasm-js-json-api": `// JSON API as a WebAssembly component: GET /, GET /time, POST /echo {"any": "json"}.
// A new instance serves every request, so keep no state in module variables.
addEventListener("fetch", (event) => {
  event.respondWith(route(event.request));
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function route(request) {
  const path = new URL(request.url).pathname.replace(/\\/+$/, "");
  if (request.method === "GET" && path.endsWith("/time")) return json({ now: new Date().toISOString() });
  if (request.method === "POST" && path.endsWith("/echo")) {
    try {
      return json({ echo: await request.json() });
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
  }
  if (request.method === "GET") return json({ app: "{{SLUG}}", try: ["GET /time", "POST /echo"] });
  return json({ error: "not_found" }, 404);
}
`,
};

export const WASM_RUST_TEMPLATE = "wasm-rust-hello";

export function renderWasmJsTemplate(name: string, slug: string): string | undefined {
  const src = WASM_JS_TEMPLATES[name];
  return src === undefined ? undefined : src.replaceAll("{{SLUG}}", slug);
}

export function renderTemplate(name: string, slug: string): string | undefined {
  const src = TEMPLATES[name];
  return src === undefined ? undefined : src.replaceAll("{{SLUG}}", slug);
}
