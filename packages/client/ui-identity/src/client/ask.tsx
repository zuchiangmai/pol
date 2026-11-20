// The ask for an identity (owner 2026-11-20, 「改成需要時才問」): someone with
// no identity here reads the city as a visitor, and is asked to make one or to
// log in only when something they did is to be signed (the kernel's
// store/no-identity, packages/device records.ts). One sheet over the page,
// with the welcome's words and its two ways in; closed, it asks nothing more,
// and what they did is not done.
//
// Given props and nothing else: whether it is open (useAsking), the two ways
// in and the close, as actions (asker.ts), and `t` for the identity's words;
// the welcome's line and the two ways in keep the domains they are
// translated in.

import type { EntryProps, Source } from "@pol/ui";
import { domain } from "@pol/ui/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";

const tShell = domain("pol-shell");
const tKernel = domain("kernel");

/** What the ask's registration hands it (asker.ts). */
export interface AskFace {
  readonly hooks: { readonly asking: Source<boolean> };
  /** 新建身份: the page that makes one. */
  readonly make: () => void;
  /** 登录: the page that takes one from another device, or from the recovery key. */
  readonly login: () => void;
  /** Closed with neither. */
  readonly close: () => void;
}

export type AskProps = EntryProps<"shell.overlay", AskFace, never, "pol-identity">;

export function AskIdentity({ useAsking, make, login, close, t }: AskProps): ReactNode {
  const open = useAsking((asking) => asking);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tShell("欢迎来到本城")}
      description={t("这台设备上还没有身份。")}
      closeLabel={t("关闭")}
      actions={
        <>
          <Button onClick={login}>{tKernel("登录")}</Button>
          <Button variant="primary" onClick={make}>
            {tKernel("新建身份")}
          </Button>
        </>
      }
    />
  );
}
