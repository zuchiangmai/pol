import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useId, useState } from "react";
import type { Words } from "./page.tsx";

/** How the asking stands (registerer.ts). */
export interface Registering {
  readonly open: boolean;
  /** The key was given and the directory is being asked to take the identity. */
  readonly busy: boolean;
  /** Why it was not registered, in the person's words; undefined when nothing went wrong. */
  readonly error: string | undefined;
  /** The identity's number, the account a password manager keeps the recovery key under (client/save-card.tsx). */
  readonly did: string | undefined;
}

/** What the sheet's registration hands it (registerer.ts). */
export interface RegisterFace {
  readonly hooks: { readonly registering: Source<Registering> };
  /** 重新注册, with what the person typed or their password manager filled in. */
  readonly register: (text: string) => void;
  /** 以后: closed without registering. */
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
