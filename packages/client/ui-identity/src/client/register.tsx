// 身份未注册 (owner 2026-11-20, 「这个提示做」; the screens are on the canvas
// "身份未注册：提示与恢复"): the directory does not have the identity on this
// device, and only the person can put it back, with their recovery key (the
// kernel's ctx.registration; a device that still holds the key registers
// again by itself, and this is not shown). One sheet over the page: what is
// wrong in one line, the key, 重新注册, and 以后.
//
// Given props and nothing else: how the asking stands (useRegistering), the
// two actions (registerer.ts), and `t` for the identity's words; the sheet's
// own sentences keep the shell's domain they are translated in. What they type
// is the sheet's own and is let go of when it closes.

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

export type RegisterProps = EntryProps<"shell.overlay", RegisterFace, never, "pol-identity">;

export function RegisterAgain({ useRegistering, register, later, words, t }: RegisterProps): ReactNode {
  const { open, busy, error, did } = useRegistering((registering) => registering);
  const [text, setText] = useState("");
  const form = useId();
  // Closed, by either button or because it was registered: the key is not kept on the page.
  if (!open && text !== "") setText("");
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) later();
      }}
      title={words["pol-shell"]("身份未注册")}
      description={words["pol-shell"]("PLC 里没有这个身份，你写的内容暂时发不出去。")}
      closeLabel={t("关闭")}
      closable={!busy}
      dismissOutside={!busy}
      actions={
        <>
          <Button onClick={later} disabled={busy}>
            {words["pol-shell"]("以后")}
          </Button>
          <Button variant="primary" type="submit" form={form} disabled={busy || text.trim() === ""}>
            {busy ? words["pol-shell"]("正在 PLC 注册…") : words["pol-shell"]("重新注册")}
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
        {/* The account the key is kept under, for a password manager to find it; not shown. */}
        <input type="text" name="username" autoComplete="username" value={did ?? ""} readOnly hidden />
        <Input
          type="password"
          name="password"
          autoComplete="current-password"
          label={t("恢复密钥")}
          error={error}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      </form>
    </Sheet>
  );
}
