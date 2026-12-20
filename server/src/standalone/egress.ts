// Outbound fetch for the standalone console (OAuth/OIDC, webhooks, Git, update checks, DNS-over-HTTPS).
//
// On rt the runtime's egress guard keeps guest fetch off loopback, private and link-local networks. Here we
// enforce the same at connection time: the address the socket connects to is the one we checked (a lookup
// hook on node:http/https), so DNS rebinding between a check and the connect cannot slip through. Every
// redirect hop is checked again. The configured runtime origin is the one private destination allowed; it is
// operator configuration, never a tenant-supplied URL.

import { BlockList, isIP } from "node:net";
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";

/** Ranges no tenant-reachable fetch may connect to (IANA special-purpose registries, v4 and v6). */
const DENY = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) DENY.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128], ["::1", 128], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) DENY.addSubnet(net, bits, "ipv6");

/** The IPv4 address an IPv6 address carries (mapped, NAT64, 6to4, compatible), else null. */
function embeddedV4(ip: string): string | null {
  const v = ip.toLowerCase();
  const dotted = /^(?:::ffff:|::ffff:0:|64:ff9b::|::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (dotted) return dotted[1] ?? null;
  const groups = expandV6(v);
  if (!groups) return null;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zero = (n: number) => groups.slice(0, n).every((g) => g === 0);
  if (zero(5) && groups[5] === 0xffff) return v4(groups[6] ?? 0, groups[7] ?? 0); // ::ffff:a.b.c.d
  if (zero(6)) return v4(groups[6] ?? 0, groups[7] ?? 0); // ::a.b.c.d (deprecated compatible)
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return v4(groups[6] ?? 0, groups[7] ?? 0);
  if (groups[0] === 0x2002) return v4(groups[1] ?? 0, groups[2] ?? 0); // 6to4
  return null;
}

function expandV6(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const part = (s: string | undefined) => (s ? s.split(":").map((g) => parseInt(g, 16)) : []);
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const all = [...head, ...new Array<number>(Math.max(fill, 0)).fill(0), ...tail];
  return all.length === 8 && all.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? all : null;
}

/** True for loopback, private, link-local, CGNAT, multicast, documentation and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  let v = ip.trim();
  if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1);
  v = v.replace(/%.*$/, ""); // zone id
  const family = isIP(v);
  if (family === 4) return DENY.check(v, "ipv4");
  if (family !== 6) return true; // not an address: refuse
  const v4 = embeddedV4(v);
  if (v4 !== null) return isIP(v4) !== 4 || DENY.check(v4, "ipv4");
  return DENY.check(v, "ipv6");
}

export class EgressDenied extends TypeError {
  constructor(target: string) {
    super(`egress_denied: ${target} is not a public address`);
    this.name = "EgressDenied";
  }
}

export type Resolve = (host: string) => Promise<LookupAddress[]>;


export interface EgressOptions {
  /** Origins allowed even on private addresses (the configured runtime). Read on every request. */
  allowedOrigins: () => readonly string[];
  /** Name resolution (tests); defaults to the system resolver. */
  resolve?: Resolve;
  /** Transport for the allowed origins; defaults to globalThis.fetch. */
  direct?: typeof fetch;
}

const MAX_REDIRECTS = 5;
const NULL_BODY = new Set([101, 204, 205, 304]);

/** A fetch that refuses non-public destinations except `allowedOrigins`. Denials reject with EgressDenied. */
export function guardedFetch(opts: EgressOptions): typeof fetch {
  const resolve = opts.resolve ?? ((host: string) => dnsLookup(host, { all: true, verbatim: true }));
  const direct = opts.direct ?? globalThis.fetch.bind(globalThis);

  // Checked at connect time: the socket connects to exactly the addresses validated here.
  const lookup = (host: string, o: { all?: boolean | undefined }, cb: (e: Error | null, a: string | LookupAddress[], f?: number) => void) => {
    resolve(host).then(
      (addrs) => {
        if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return cb(new EgressDenied(host), []);
        if (o.all) return cb(null, addrs);
        const a = addrs[0] as LookupAddress;
        cb(null, a.address, a.family);
      },
      (e: Error) => cb(e, []),
    );
  };

  return async (input, init) => {
    let req = new Request(input, init);
    for (let hop = 0; ; hop++) {
      const url = new URL(req.url);
      if (opts.allowedOrigins().includes(url.origin)) return direct(req);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new EgressDenied(url.protocol);
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) && isPrivateAddress(host)) throw new EgressDenied(host);
      const res = await send(req, url, lookup);
      const loc = res.headers.get("location");
      if (res.status < 300 || res.status > 399 || !loc || req.redirect === "manual") return res;
      if (req.redirect === "error") throw new TypeError("fetch: redirect refused");
      if (hop >= MAX_REDIRECTS) throw new TypeError("fetch: too many redirects");
      await res.body?.cancel();
      const next = new URL(loc, url);
      const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && req.method === "POST");
      const headers = new Headers(req.headers);
      if (next.origin !== url.origin) for (const h of ["authorization", "cookie", "proxy-authorization"]) headers.delete(h);
      const body = toGet || req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      if (toGet) for (const h of ["content-type", "content-length"]) headers.delete(h);
      req = new Request(next, { method: toGet ? "GET" : req.method, headers, signal: req.signal, redirect: req.redirect, ...(body ? { body } : {}) });
    }
  };
}

async function send(req: Request, url: URL, lookup: http.RequestOptions["lookup"]): Promise<Response> {
  const body = req.method === "GET" || req.method === "HEAD" ? null : new Uint8Array(await req.arrayBuffer());
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => (headers[k] = v));
  headers["accept-encoding"] = "identity"; // raw node:http does not decompress
  if (body) headers["content-length"] = String(body.length);
  const mod = url.protocol === "https:" ? https : http;
  return new Promise<Response>((ok, fail) => {
    const r = mod.request(
      { protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || undefined, path: `${url.pathname}${url.search}`, method: req.method, headers, lookup, signal: req.signal },
      (res) => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) for (const x of v) h.append(k, x);
          else if (v !== undefined) h.set(k, v);
        }
        const status = res.statusCode ?? 502;
        const nullBody = NULL_BODY.has(status) || req.method === "HEAD";
        if (nullBody) res.resume();
        ok(new Response(nullBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, statusText: res.statusMessage ?? "", headers: h }));
      },
    );
    r.on("error", fail);
    r.end(body ?? undefined);
  });
}
