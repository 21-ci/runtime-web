import { describe, expect, it } from "vitest";
import { APPS, createApp, errOf, world } from "../apps/helpers.ts";

describe("avatar and app icon routes", () => {
  it("stores, reads back and clears an avatar, and rejects bad pictures and glyphs", async () => {
    const w = await world();
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect((await w.admin.call("PUT", "/api/me/avatar", { kind: "image", value: png })).status).toBe(200);
    const me = await (await w.admin.call("GET", "/api/me")).json();
    expect(me.avatar).toEqual({ kind: "image", value: png });
    expect((await w.admin.call("PUT", "/api/me/avatar", { kind: "icon", value: "🚀" })).status).toBe(200);
    for (const body of [{ kind: "image", value: "data:text/html;base64,AAAA" }, { kind: "image", value: "data:image/png;base64," + "A".repeat(200_001) }, { kind: "icon", value: "<b>" }, { kind: "x", value: "a" }]) {
      const r = await w.admin.call("PUT", "/api/me/avatar", body);
      expect(r.status).toBe(422);
    }
    expect((await w.admin.call("DELETE", "/api/me/avatar")).status).toBe(204);
    expect((await (await w.admin.call("GET", "/api/me")).json()).avatar).toBeNull();
  });

  it("sets and clears an app icon and refuses an unknown glyph", async () => {
    const w = await world();
    await createApp(w.admin, "hello");
    expect((await w.admin.call("PUT", `${APPS}/hello/icon`, { icon: "rocket", hue: "blue" })).status).toBe(204);
    expect((await (await w.admin.call("GET", "/api/orgs/acme/app-icons")).json()).items).toEqual({ hello: { icon: "rocket", hue: "blue" } });
    const bad = await w.admin.call("PUT", `${APPS}/hello/icon`, { icon: "nope", hue: "blue" });
    expect(bad.status).toBe(422);
    expect((await errOf(bad)).code).toBe("invalid");
    expect((await w.admin.call("DELETE", `${APPS}/hello/icon`)).status).toBe(204);
    expect((await (await w.admin.call("GET", "/api/orgs/acme/app-icons")).json()).items).toEqual({});
  });
});
