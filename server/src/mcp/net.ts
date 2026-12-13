// Outbound requests of the MCP feature. The target is user-chosen, so every URL is https (http only in dev),
// carries no credentials, and its host must be public. Redirects are refused (a redirect could point inward),
// requests time out and bodies are capped.

import type { Deps } from "../app.ts";
import { assertPublicHost, validUrl } from "../auth/oauth.ts";
import { badRequest } from "../http/errors.ts";

const TIMEOUT_MS = 10_000;
const MAX_BODY = 1 << 20;

/** Normalises and checks a URL the console will call. Throws a 400 naming `field`. */
export async function checkUrl(deps: Deps, raw: string, field: string): Promise<string> {
  const dev = deps.config.insecureCookies;
  const bad = (why: string) => badRequest("invalid_url", `${field}: ${why}`, { field });
  if (raw.length > 2048 || !validUrl(raw, dev)) throw bad(dev ? "must be an http(s) URL" : "must be an https URL");
  const u = new URL(raw);
  if (u.username || u.password) throw bad("must not contain credentials");
  u.hash = "";
  // Dev (insecure cookies, local http) may point at loopback mocks; production never.
  if (!dev) {
    try {
      await assertPublicHost(deps, u.hostname);
    } catch (e) {
      throw bad(e instanceof Error ? e.message.replace(/^oauth: /, "") : "host is not public");
    }
  }
  return u.toString();
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
}

export async function send(deps: Deps, url: string, init: RequestInit, field = "url"): Promise<Reply> {
  const target = await checkUrl(deps, url, field);
  const res = await (deps.fetch ?? globalThis.fetch.bind(globalThis))(target, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw badRequest("response_too_large", "the server's response is too large");
      }
      chunks.push(value);
    }
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return { status: res.status, headers: res.headers, text: new TextDecoder().decode(all) };
}

export function parseJson(r: Reply): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(r.text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
