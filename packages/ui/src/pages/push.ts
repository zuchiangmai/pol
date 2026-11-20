// 出品 (/push) for now: the data tree packages/app-push draws into push.page,
// under the shell's bar, on 工坊's ground (the two are the halves of V0.2's
// 工坊). Transitional (P1b): this file goes, with its one line in index.tsx,
// once 出品's own interface plugin registers its page in `main` and its
// address with ctx.layout (feat/ui-push).

import { domain } from "../words.ts";
import type { ShellPages } from "./shell.ts";

const tShell = domain("pol-shell");

export function pushPage(shell: ShellPages): void {
  shell.page({ key: "shell.push", exact: ["/push"], title: () => tShell("出品"), wide: true });
  shell.treePage("shell.push", {
    slot: "push.page",
    trees: () => shell.drawn("push.page"),
    head: shell.headOf(
      () => tShell("出品"),
      (city) => city.dot("stoa", "kiln"),
    ),
  });
}
