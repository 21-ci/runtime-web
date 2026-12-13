// The caller's avatar: an uploaded picture (a small data URL) or a picked glyph (emoji / icon name).
// Kept in its own table, created on first use, so it needs no change to the shared schema list.

import type { Deps } from "../app.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { invalid } from "../http/errors.ts";
import { json, noContent, readJson } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import type { Db } from "../storage/types.ts";

export type Avatar = { kind: "image" | "icon"; value: string };

/** The data URL of a picture is capped well under the 1 MiB request limit; the console resizes to 256px first. */
const MAX_IMAGE = 200_000;
const IMAGE_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const GLYPH = /^(?:[\p{L}\p{N}\p{Extended_Pictographic}\p{Emoji_Component}_-]|\u200d|\ufe0f){1,32}$/u;

const ready = new WeakMap<Db, Promise<unknown>>();
function ensure(db: Db): Promise<unknown> {
  let p = ready.get(db);
  if (!p) {
    p = db
      .run(
        `CREATE TABLE IF NOT EXISTS user_avatars (
           user_id TEXT PRIMARY KEY REFERENCES users(id),
           kind TEXT NOT NULL,
           value TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         )`,
      )
      .catch((e: unknown) => {
        ready.delete(db);
        throw e;
      });
    ready.set(db, p);
  }
  return p;
}

export async function avatarOf(db: Db, userId: string): Promise<Avatar | null> {
  await ensure(db);
  const rows = await db.all<{ kind: string; value: string }>("SELECT kind, value FROM user_avatars WHERE user_id = ?", [userId]);
  const row = rows[0];
  return row ? { kind: row.kind === "image" ? "image" : "icon", value: row.value } : null;
}

export function registerAvatar(r: Router, deps: Deps): void {
  r.put(
    "/api/me/avatar",
    requireSession(deps, async (ctx) => {
      const body = await readJson(ctx.req);
      const kind = body.kind;
      const value = typeof body.value === "string" ? body.value : "";
      if (kind === "image") {
        if (value.length > MAX_IMAGE) throw invalid({ value: "picture is too large" });
        if (!IMAGE_URL.test(value)) throw invalid({ value: "picture must be a png, jpeg or webp data URL" });
      } else if (kind === "icon") {
        if (!GLYPH.test(value)) throw invalid({ value: "icon must be an emoji or an icon name" });
      } else {
        throw invalid({ kind: "kind must be image or icon" });
      }
      const db = await dbOf(deps);
      await ensure(db);
      await db.run(
        `INSERT INTO user_avatars (user_id, kind, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, updated_at = excluded.updated_at`,
        [authOf(ctx).user.id, kind, value, deps.now()],
      );
      return json({ kind, value });
    }),
  );

  r.delete(
    "/api/me/avatar",
    requireSession(deps, async (ctx) => {
      const db = await dbOf(deps);
      await ensure(db);
      await db.run("DELETE FROM user_avatars WHERE user_id = ?", [authOf(ctx).user.id]);
      return noContent();
    }),
  );
}
