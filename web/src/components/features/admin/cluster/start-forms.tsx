import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";

import { clusterApi, useClusterAction } from "./use-cluster";

// host or IPv4 or [IPv6], optional port. No scheme, path or userinfo.
const ADDRESS = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:\d{1,5})?$/;
const ADDRESS_MAX = 253;

export function validAddress(v: string): boolean {
  if (v.length > ADDRESS_MAX) return false;
  const m = ADDRESS.exec(v);
  if (!m) return false;
  if (!m[3]) return true;
  const port = Number(m[3].slice(1));
  return port >= 1 && port <= 65535;
}

function parsePriority(v: string): number | null {
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= 0 && n <= 100 ? n : null;
}

type Fields = { advertise: string; region: string; priority: string };

function CommonFields({ idp, f, set }: { idp: string; f: Fields; set: (v: Fields) => void }) {
  const { t } = useTranslation("cluster");
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idp}-advertise`}>{t("form.advertise")}</Label>
        <Input id={`${idp}-advertise`} value={f.advertise} autoComplete="off" placeholder="10.0.0.1:7946" onChange={(e) => set({ ...f, advertise: e.target.value })} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idp}-region`}>{t("form.region")}</Label>
          <Input id={`${idp}-region`} value={f.region} autoComplete="off" onChange={(e) => set({ ...f, region: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idp}-priority`}>{t("form.priority")}</Label>
          <Input id={`${idp}-priority`} type="number" inputMode="numeric" min={0} max={100} value={f.priority} onChange={(e) => set({ ...f, priority: e.target.value })} />
        </div>
      </div>
    </>
  );
}

const EMPTY: Fields = { advertise: "", region: "", priority: "50" };

function Create() {
  const { t } = useTranslation("cluster");
  const [name, setName] = useState("");
  const [f, setF] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const create = useClusterAction(clusterApi.create, { success: t("create.done") });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError(t("create.nameRequired"));
    if (!validAddress(f.advertise.trim())) return setError(t("form.advertiseInvalid"));
    const priority = parsePriority(f.priority.trim());
    if (priority === null) return setError(t("form.priorityInvalid"));
    setError(null);
    create.mutate({ name: name.trim(), advertise_addr: f.advertise.trim(), ...(f.region.trim() ? { region: f.region.trim() } : {}), priority });
  }

  return (
    <form onSubmit={submit} noValidate>
      <SectionCard title={t("create.title")} description={t("create.description")}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cl-create-name">{t("create.name")}</Label>
            <Input id="cl-create-name" value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          </div>
          <CommonFields idp="cl-create" f={f} set={setF} />
          {error ? <p role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
          <div><Button type="submit" disabled={create.isPending}>{t("create.submit")}</Button></div>
        </div>
      </SectionCard>
    </form>
  );
}

function Join() {
  const { t } = useTranslation("cluster");
  const [token, setToken] = useState("");
  const [address, setAddress] = useState("");
  const [f, setF] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const join = useClusterAction(clusterApi.join, { success: t("join.done") });

  function submit(e: FormEvent) {
    e.preventDefault();
    const addr = address.trim();
    if (!token.trim()) return setError(t("join.tokenRequired"));
    if (addr && !validAddress(addr)) return setError(t("join.addressInvalid"));
    if (!validAddress(f.advertise.trim())) return setError(t("form.advertiseInvalid"));
    const priority = parsePriority(f.priority.trim());
    if (priority === null) return setError(t("form.priorityInvalid"));
    setError(null);
    join.mutate({
      token: token.trim(),
      ...(addr ? { address: addr } : {}),
      advertise_addr: f.advertise.trim(),
      ...(f.region.trim() ? { region: f.region.trim() } : {}),
      priority,
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      <SectionCard title={t("join.title")} description={t("join.description")}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cl-join-token">{t("join.token")}</Label>
            <textarea
              id="cl-join-token"
              value={token}
              rows={3}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setToken(e.target.value)}
              className="w-full rounded-md border border-line-strong bg-field px-3 py-2 font-mono text-sm text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-focus"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cl-join-address">{t("join.address")}</Label>
            <Input id="cl-join-address" value={address} autoComplete="off" placeholder="node.example.com:7946" onChange={(e) => setAddress(e.target.value)} />
            <p className="text-xs text-muted">{t("join.addressHint")}</p>
          </div>
          <CommonFields idp="cl-join" f={f} set={setF} />
          {error ? <p role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
          <div><Button type="submit" disabled={join.isPending}>{t("join.submit")}</Button></div>
        </div>
      </SectionCard>
    </form>
  );
}

export function StartForms() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Create />
      <Join />
    </div>
  );
}
