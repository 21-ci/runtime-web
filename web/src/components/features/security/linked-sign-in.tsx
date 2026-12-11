import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormField } from "@/components/auth/auth-form";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuthProviders } from "@/hooks/auth";
import { ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

import {
  useIdentities,
  useLinkProvider,
  useMe,
  useUnlinkIdentity,
  type Reauth,
} from "./hooks";

// LinkedSignInSection lists the identities linked to this account and the OAuth providers the
// instance offers. OAuth sign-in never links by email, so linking happens only from this signed-in
// page, and both linking and unlinking ask for the password (or a 2FA code) again.
export function LinkedSignInSection() {
  const providers = useAuthProviders();
  const identities = useIdentities();
  const me = useMe();
  const link = useLinkProvider();
  const unlink = useUnlinkIdentity();
  const { t } = useTranslation("security");
  // The callback redirects back here with ?error=identity_taken when the identity belongs elsewhere.
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("error") ===
    "identity_taken"
      ? t("linked.identityTaken")
      : null,
  );
  const [pending, setPending] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const totp = me.data?.user.totp_enabled ?? false;

  // reauth returns the credentials to send, or null after reporting that none were entered.
  function reauth(): Reauth | null {
    if (password) return { password };
    if (totp && code.trim()) return { code: code.trim() };
    setError(t("linked.needReauth"));
    return null;
  }

  function reauthError(err: unknown, fallback: string): string {
    if (!(err instanceof ApiError)) return fallback;
    if (err.code === "invalid_credentials") return t("wrongPassword");
    if (err.code === "invalid_code") return t("wrongCode");
    if (err.code === "identity_taken") return t("linked.identityTaken");
    if (err.code === "last_sign_in_method") return t("linked.lastMethod");
    return fallback;
  }

  function startLink(provider: string) {
    setError(null);
    const auth = reauth();
    if (!auth) return;
    setPending(provider);
    link.mutate(
      { provider, ...auth },
      {
        onError: (err) => {
          setPending(null);
          setError(reauthError(err, t("linked.failed")));
        },
      },
    );
  }

  function startUnlink(id: string) {
    setError(null);
    const auth = reauth();
    if (!auth) return;
    setPending(id);
    unlink.mutate(
      { id, ...auth },
      {
        onSuccess: () => toast.success(t("linked.unlinked")),
        onError: (err) => setError(reauthError(err, t("linked.unlinkFailed"))),
        onSettled: () => setPending(null),
      },
    );
  }

  const linked = identities.data ?? [];
  const available = providers.data?.providers ?? [];

  return (
    <section
      aria-labelledby="linked-heading"
      aria-label={t("linked.title")}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5 shadow-card"
    >
      <div>
        <h2 id="linked-heading" className="text-[15px] font-semibold">
          {t("linked.title")}
        </h2>
        <p className="text-sm text-muted">{t("linked.description")}</p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          {totp ? t("linked.reauthTotp") : t("linked.reauth")}
        </p>
        <FormField
          label={t("passwordLabel")}
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {totp ? (
          <FormField
            label={t("codeLabel")}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium text-muted">
          {t("linked.linkedTitle")}
        </h3>
        {identities.isPending ? (
          <Skeleton className="h-12 w-full" />
        ) : linked.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {linked.map((i) => {
              const name =
                providers.data?.providers.find((p) => p.id === i.provider)
                  ?.name ?? i.provider;
              return (
                <li
                  key={i.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-line p-3"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-medium">{name}</span>
                    <span className="truncate text-sm text-muted">
                      {i.display}
                      {i.created_at
                        ? ` · ${t("linked.linkedAt", { time: formatDateTime(i.created_at) })}`
                        : ""}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={t("linked.unlinkLabel", {
                      name,
                      account: i.display,
                    })}
                    disabled={pending !== null}
                    onClick={() => startUnlink(i.id)}
                  >
                    {t("linked.unlink")}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t("linked.noneLinked")}</p>
        )}
      </div>

      {providers.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : available.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {available.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-3 rounded-md border border-line p-3"
            >
              <span className="text-sm font-medium">{p.name}</span>
              <Button
                size="sm"
                variant="secondary"
                aria-label={t("linked.linkLabel", { name: p.name })}
                disabled={pending !== null}
                onClick={() => startLink(p.id)}
              >
                {t("linked.link")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("linked.none")}</p>
      )}
    </section>
  );
}
