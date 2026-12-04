import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";
import type { Words } from "./page.tsx";

/** What the ask's registration hands it (asker.ts). */
export interface AskFace {
  readonly hooks: { readonly asking: Source<boolean> };
  /** 新建身份: the page that makes one. */
  readonly make: () => void;
  /** 登录: the page that takes one from another device, or from the recovery key. */
  readonly login: () => void;
  /** Closed with neither. */
  readonly close: () => void;
  readonly words: Words;
}

type AskProps = EntryProps<"shell.overlay", AskFace, never, "pol-identity">;

export function AskIdentity({ useAsking, make, login, close, words, t }: AskProps): ReactNode {
  const open = useAsking((asking) => asking);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={words["pol-shell"]("Welcome to this city")}
      description={t("Sign in or sign up first.")}
      closeLabel={t("Close")}
      actions={
        <>
          <Button onClick={login}>{words.kernel("Sign In")}</Button>
          <Button variant="primary" onClick={make}>
            {t("Sign Up")}
          </Button>
        </>
      }
    />
  );
}
