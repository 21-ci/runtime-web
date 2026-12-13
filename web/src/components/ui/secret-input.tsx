import * as React from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

import { Input } from "./input";

// SecretInput is a field for a password, a key or a token: the value is masked until the user
// asks to see it. It takes every Input prop except `type`, which it owns.
type Props = Omit<React.ComponentProps<typeof Input>, "type"> & {
  /** Start with the value in view, for a field that is usually not a secret. */
  defaultShown?: boolean;
};

export const SecretInput = React.forwardRef<HTMLInputElement, Props>(
  ({ className, defaultShown = false, ...props }, ref) => {
    const { t } = useTranslation("common");
    const [shown, setShown] = React.useState(defaultShown);
    const label = shown ? t("hideSecret") : t("showSecret");
    return (
      <div className="relative">
        <Input ref={ref} type={shown ? "text" : "password"} className={cn("pe-10", className)} {...props} />
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={shown}
          onClick={() => setShown((v) => !v)}
          className="absolute end-1 top-1/2 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-muted outline-none transition-colors duration-[120ms] hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
        >
          {shown ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
        </button>
      </div>
    );
  },
);
SecretInput.displayName = "SecretInput";

/** SecretValue shows a secret the console generated (a token, a key): masked until revealed, with a copy button. */
export function SecretValue({ value, copyLabel, className }: { value: string; copyLabel?: string; className?: string }) {
  const { t } = useTranslation("common");
  const [shown, setShown] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const reveal = shown ? t("hideSecret") : t("showSecret");
  return (
    <div className={cn("flex items-center gap-1 rounded-lg border border-line bg-panel p-2 ps-3", className)}>
      <code className="min-w-0 flex-1 break-all font-mono text-sm" data-secret-shown={shown}>
        {shown ? value : "•".repeat(Math.min(value.length, 32))}
      </code>
      <button
        type="button"
        aria-label={reveal}
        title={reveal}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
        className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
      >
        {shown ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
      </button>
      <button
        type="button"
        aria-label={copyLabel ?? t("copy")}
        title={copyLabel ?? t("copy")}
        onClick={() => {
          void navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
        className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
      >
        {copied ? <Check aria-hidden="true" className="size-4 text-success" /> : <Copy aria-hidden="true" className="size-4" />}
      </button>
    </div>
  );
}
