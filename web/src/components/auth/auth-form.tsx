import { useEffect, useId, useRef, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";

// AuthForm wraps a <form> and moves focus to the first invalid field whenever errors change.
function AuthForm({
  errors,
  onSubmit,
  children,
}: {
  errors: Record<string, string>;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  // Focus follows the first error field only, so typing in later invalid fields does not steal focus.
  const firstKey = Object.keys(errors)[0] ?? "";

  useEffect(() => {
    if (firstKey) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [firstKey]);

  return (
    <form ref={ref} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      {children}
    </form>
  );
}

// FormField renders a label, optional hint and input, and an inline error. The input is wired
// with aria-invalid and aria-describedby (hint and error ids).
function FormField({
  label,
  name,
  error,
  hint,
  ...input
}: { label: string; name: string; error?: string; hint?: string } & Omit<React.ComponentProps<"input">, "size">) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  // A password is masked with a control to reveal it; SecretInput owns the field's type.
  const secret = input.type === "password";
  const field = { id, name, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy };
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {hint ? (
        <p id={hintId} className="-mt-1 text-sm text-muted">
          {hint}
        </p>
      ) : null}
      {secret ? <SecretInput {...field} {...(omit(input, ["type"]) as ComponentProps<typeof SecretInput>)} /> : <Input {...field} {...input} />}
      {error ? (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export { AuthForm, FormField };

// omit drops keys from an object, for props a component owns itself.
function omit<T extends object, K extends keyof T>(obj: T, keys: K[]): Omit<T, K> {
  const out = { ...obj };
  for (const key of keys) delete out[key];
  return out;
}
