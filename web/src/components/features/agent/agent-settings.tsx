import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  apiErrorMessage,
  useAgentConfig,
  useSaveAgentConfig,
  type AgentConfig,
  type AgentConfigRequest,
  type ApprovalMode,
} from "@/lib/agent-api";

// AgentSettings edits the org's agent configuration. Org admins only; the caller gates the tab.
export function AgentSettings({ org }: { org: string }) {
  const { t } = useTranslation("agent");
  const config = useAgentConfig(org, true);

  if (config.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
      </div>
    );
  }
  if (config.isError) {
    return <p className="text-sm text-danger-text">{apiErrorMessage(config.error, t("genericError"))}</p>;
  }
  // Remount the form when a save lands so it reflects the server's stored values and clears the key field.
  return <SettingsForm key={config.dataUpdatedAt} org={org} config={config.data} />;
}

function SettingsForm({ org, config }: { org: string; config: AgentConfig }) {
  const { t } = useTranslation("agent");
  const save = useSaveAgentConfig(org);
  const baseUrlId = useId();
  const modelId = useId();
  const keyId = useId();
  const modeId = useId();

  const [baseUrl, setBaseUrl] = useState(config.base_url);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<ApprovalMode>(config.approval_mode);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body: AgentConfigRequest = {
      base_url: baseUrl.trim(),
      model: model.trim(),
      approval_mode: mode,
    };
    // An empty key field keeps the stored key; it is only sent when the admin types a new one.
    if (apiKey.trim() !== "") body.api_key = apiKey.trim();
    save.mutate(body, {
      onSuccess: () => toast.success(t("settings.saved")),
      onError: (err) => toast.error(apiErrorMessage(err, t("genericError"))),
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor={baseUrlId}>{t("settings.baseUrl")}</Label>
        <Input
          id={baseUrlId}
          type="url"
          required
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.example.com/v1"
          autoComplete="off"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={modelId}>{t("settings.model")}</Label>
        <Input
          id={modelId}
          required
          value={model}
          onChange={(e) => setModel(e.target.value)}
          autoComplete="off"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={keyId}>{t("settings.apiKey")}</Label>
        <SecretInput
          id={keyId}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={config.has_key ? "••••••••••••" : ""}
          autoComplete="new-password"
        />
        <p className="text-xs text-muted">
          {config.has_key ? t("settings.apiKeySet") : t("settings.apiKeyMissing")} {t("settings.apiKeyHint")}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={modeId}>{t("settings.approvalMode")}</Label>
        <Select value={mode} onValueChange={(v) => setMode(v as ApprovalMode)}>
          <SelectTrigger id={modeId} className="h-9 px-3 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">{t("settings.approvalModes.manual")}</SelectItem>
            <SelectItem value="auto">{t("settings.approvalModes.auto")}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted">
          {mode === "auto" ? t("settings.approvalHint.auto") : t("settings.approvalHint.manual")}
        </p>
      </div>

      <div className="flex justify-end">
        <Button type="submit" variant="default" disabled={save.isPending}>
          {save.isPending ? t("settings.saving") : t("settings.save")}
        </Button>
      </div>
    </form>
  );
}
