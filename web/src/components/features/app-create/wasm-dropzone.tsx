import { CheckCircle2, Cpu, FileUp, TriangleAlert, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { IconTile } from "@/components/ui/icon-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { inspectWasm, MAX_WASM_UPLOAD, type WasmReport } from "@/lib/playground/inspect";

type Props = {
  file: File | null;
  onFile: (file: File | null) => void;
  /** What the pre-flight read found, each time a file is chosen or replaced. */
  onReport: (report: WasmReport | null) => void;
  error?: string;
};

// WasmDropzone takes the WebAssembly component for a new app: drop it or pick it. Once chosen, it
// reads the file the way the runtime will judge it, so a wrong file is caught here and not after
// a failed upload.
export function WasmDropzone({ file, onFile, onReport, error }: Props) {
  const { t } = useTranslation(["apps", "operator"]);
  const input = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<WasmReport | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const max = formatBytes(MAX_WASM_UPLOAD);

  /* eslint-disable react-hooks/set-state-in-effect -- the file changing resets what was derived from the old one */
  useEffect(() => {
    let alive = true;
    setReport(null);
    setTooLarge(false);
    setReadFailed(false);
    onReport(null);
    if (!file) return;
    if (file.size > MAX_WASM_UPLOAD) {
      setTooLarge(true);
      return;
    }
    file
      .arrayBuffer()
      .then((buffer) => {
        if (!alive) return;
        const next = inspectWasm(new Uint8Array(buffer));
        setReport(next);
        onReport(next);
      })
      .catch(() => {
        if (alive) setReadFailed(true);
      });
    return () => {
      alive = false;
    };
    // onReport is a state setter from the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function pick(list: FileList | null) {
    const chosen = list?.[0];
    if (chosen) onFile(chosen);
  }

  const checks: { ok: boolean; text: string }[] = [];
  if (tooLarge) checks.push({ ok: false, text: t("new.wasm.tooLarge", { max }) });
  else if (readFailed) checks.push({ ok: false, text: t("new.wasm.readFailed") });
  else if (report) {
    checks.push({
      ok: report.kind === "component",
      text: report.kind === "component" ? t("new.wasm.check.component") : report.kind === "module" ? t("new.wasm.check.module") : t("new.wasm.check.notWasm"),
    });
    if (report.handler) checks.push({ ok: true, text: t("new.wasm.check.handler", { name: report.handler }) });
    else if (report.issues.includes("no_handler")) checks.push({ ok: false, text: t("new.wasm.check.noHandler") });
    if (report.imports === null) checks.push({ ok: true, text: t("new.wasm.check.unreadable") });
    else if (report.badImports.length > 0) checks.push({ ok: false, text: t("new.wasm.check.badImports", { names: report.badImports.join(", ") }) });
    else checks.push({ ok: true, text: t("new.wasm.check.imports", { count: report.imports.length }) });
    checks.push({ ok: true, text: t("new.wasm.check.size", { size: formatBytes(report.bytes), max }) });
  }

  // One drop target for both states, so a file can be dropped over a chosen one to replace it.
  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event: DragEvent<HTMLDivElement>) => {
          event.preventDefault();
          setDragging(false);
          pick(event.dataTransfer.files);
        }}
        className={cn(
          "rounded-xl border-2 border-dashed bg-surface transition-colors duration-[120ms]",
          dragging ? "border-accent bg-accent-pale" : error ? "border-danger" : "border-line-strong",
        )}
      >
        {!file ? (
          <button
            type="button"
            onClick={() => input.current?.click()}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "wasm-drop-error" : undefined}
            className="flex min-h-44 w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl px-6 py-8 text-center outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            <IconTile icon={Upload} hue="purple" size="lg" solid />
            <span className="mt-1 text-sm font-medium text-text">{dragging ? t("new.wasm.dropNow") : t("new.wasm.drop")}</span>
            <span className="text-[13px] text-muted">{t("new.wasm.dropHint", { max })}</span>
            <span className="mt-1 rounded-md border border-line bg-bg px-2.5 py-1 text-[13px] font-medium text-text">{t("new.wasm.browse")}</span>
          </button>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-start gap-3">
              <IconTile icon={Cpu} hue="purple" size="md" />
              <div className="min-w-0 flex-1">
                <p className="break-all text-sm font-medium text-text">{file.name}</p>
                <p className="text-[13px] text-muted">{dragging ? t("new.wasm.dropNow") : formatBytes(file.size)}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("new.wasm.replace")} title={t("new.wasm.replace")} onClick={() => input.current?.click()}>
                  <FileUp aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("new.wasm.remove")} title={t("new.wasm.remove")} onClick={() => onFile(null)}>
                  <X aria-hidden="true" />
                </Button>
              </div>
            </div>
            {!tooLarge && !readFailed && !report ? <Skeleton className="h-20 w-full" /> : null}
            {checks.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {checks.map((check) => (
                  <li key={check.text} className={cn("flex items-start gap-2 text-[13px]", check.ok ? "text-text" : "text-danger-text")}>
                    {check.ok ? (
                      <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
                    ) : (
                      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    )}
                    <span className="min-w-0 break-words">{check.text}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept=".wasm,application/wasm"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          pick(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      {error ? (
        <p id="wasm-drop-error" role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {!file ? (
        <p className="text-xs text-muted">
          {t("wasm.cli", { ns: "operator" })} <code className="break-all font-mono">21ci push --service &lt;app&gt; component.wasm</code>
        </p>
      ) : null}
    </div>
  );
}
