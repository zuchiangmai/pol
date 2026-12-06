import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useId, useState } from "react";
import type { Words } from "./page.tsx";

export interface Registering {
  readonly open: boolean;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly did: string | undefined;
}

export interface RegisterFace {
  readonly hooks: { readonly registering: Source<Registering> };
  readonly register: (text: string) => void;
  readonly later: () => void;
  readonly words: Words;
}

type RegisterProps = EntryProps<"shell.overlay", RegisterFace, never, "pol-identity">;

export function RegisterAgain({ useRegistering, register, later, words, t }: RegisterProps): ReactNode {
  const { open, busy, error, did } = useRegistering((registering) => registering);
  const [text, setText] = useState("");
  const form = useId();
  if (!open && text !== "") setText("");
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) later();
      }}
      title={words["pol-shell"]("Identity not registered")}
      description={words["pol-shell"]("PLC doesn’t have this identity, so what you write can’t be sent for now.")}
      closeLabel={t("Close")}
      closable={!busy}
      dismissOutside={!busy}
      actions={
        <>
          <Button onClick={later} disabled={busy}>
            {words["pol-shell"]("Not Now")}
          </Button>
          <Button variant="primary" type="submit" form={form} disabled={busy || text.trim() === ""}>
            {busy ? words["pol-shell"]("Registering with PLC…") : words["pol-shell"]("Register Again")}
          </Button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && text.trim() !== "") register(text);
        }}
      >
        {}
        <input type="text" name="username" autoComplete="username" value={did ?? ""} readOnly hidden />
        <Input
          type="password"
          name="password"
          autoComplete="current-password"
          label={t("Recovery Key")}
          error={error}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      </form>
    </Sheet>
  );
}
