import { type ReactNode, useState } from "react";
import { Button } from "./button.tsx";
import { Sheet } from "./sheet.tsx";
import { Textarea } from "./textarea.tsx";
import type { Tone } from "./tone.ts";

/**
 * A sheet that asks for a reason before a refusal is sent, required unless `optional`; `onSubmit` resolves to "" when the
 * reason was taken, or to the error to show.
 */
export type ReasonSheetProps = {
  title: string;
  label: string;
  placeholder?: string;
  submitLabel: string;
  closeLabel: string;
  maxLength: number;
  optional?: boolean;
  className?: string;
  tone?: Tone | undefined;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<string>;
};

export function ReasonSheet({
  title,
  label,
  placeholder,
  submitLabel,
  closeLabel,
  maxLength,
  optional = false,
  className,
  tone,
  onClose,
  onSubmit,
}: ReasonSheetProps): ReactNode {
  const [why, setWhy] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (): Promise<void> => {
    setBusy(true);
    try {
      const said = await onSubmit(why);
      if (said === "") onClose();
      else setError(said);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      closeLabel={closeLabel}
      tone={tone}
      {...(className ? { className } : {})}
      {...(error ? { error } : {})}
      actions={
        <Button variant="primary" disabled={busy || (!optional && why.trim() === "")} onClick={() => void send()}>
          {submitLabel}
        </Button>
      }
    >
      <Textarea
        label={label}
        required={!optional}
        rows={3}
        value={why}
        maxLength={maxLength}
        dir="auto"
        placeholder={placeholder}
        onChange={(x) => setWhy(x.target.value)}
      />
    </Sheet>
  );
}
