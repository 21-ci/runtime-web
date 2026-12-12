import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { clusterApi, useClusterAction, type NodeRole } from "./use-cluster";

const ROLES: NodeRole[] = ["voter", "replica", "witness"];
const SELECT =
  "h-9 w-full rounded-md border border-line-strong bg-field px-3 text-sm text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-focus";

// The token is shown once and lives only in this component's state; closing the dialog drops it.
export function AddNodeDialog() {
  const { t } = useTranslation("cluster");
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<NodeRole>("voter");
  const [ttl, setTtl] = useState("900");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const issue = useClusterAction(clusterApi.token, { onSuccess: (r) => setToken(r.token) });

  function onOpenChange(o: boolean) {
    setOpen(o);
    if (!o) {
      setToken(null);
      setError(null);
      issue.reset();
    }
  }

  function submit() {
    const n = Number(ttl);
    if (!/^\d+$/.test(ttl.trim()) || n < 60 || n > 86400) return setError(t("add.ttlInvalid"));
    setError(null);
    issue.mutate({ role, ttl_secs: n });
  }

  async function copy() {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      toast.success(t("add.copied"));
    } catch {
      toast.error(t("add.copyFailed"));
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />
        {t("add.open")}
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("add.title")}</DialogTitle>
            <DialogDescription>{t("add.description")}</DialogDescription>
          </DialogHeader>
          {token ? (
            <div className="flex flex-col gap-3">
              <p className="text-[13px] text-muted">{t("add.once")}</p>
              <code className="break-all rounded-md border border-line bg-field p-2 text-xs">{`rt cluster join ${token} --advertise <host:port>`}</code>
              <div>
                <Button variant="secondary" onClick={() => void copy()}>{t("add.copy")}</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cl-add-role">{t("add.role")}</Label>
                <select id="cl-add-role" className={SELECT} value={role} onChange={(e) => setRole(e.target.value as NodeRole)}>
                  {ROLES.map((r) => (
                    <option key={r} value={r}>{t(`role.${r}`)}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cl-add-ttl">{t("add.ttl")}</Label>
                <Input id="cl-add-ttl" type="number" inputMode="numeric" min={60} max={86400} value={ttl} onChange={(e) => setTtl(e.target.value)} />
              </div>
              {error ? <p role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>{token ? t("add.done") : t("cancel")}</Button>
            {token ? null : <Button disabled={issue.isPending} onClick={submit}>{t("add.issue")}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
