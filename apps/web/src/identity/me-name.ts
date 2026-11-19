// The person's name in the city, on 身份 (/me). Names belong to garden
// (packages/garden: a garden/name record, first come first served, one each):
// this line only reads it and leads to 园地, where a name is taken and the
// card's name and bio are written. Nothing is written from here.

import { domain } from "@pol/ui/words";
import { h } from "./dom.ts";

const tId = domain("pol-identity");

export interface NameEnv {
  /** The person's space on the city's host (ctx.garden.mine); undefined or a throw when it cannot be read. */
  readonly mine: () => Promise<{ readonly name: string | null } | undefined>;
  /** Where 园地 opens: its app address, which leads to its page in the workshop while it is not installed. */
  readonly gardenPath: string;
  readonly go: (path: string) => void;
}

export function nameLine(env: NameEnv): HTMLElement {
  const text = h("span", {}, tId("名字：…"));
  const line = h(
    "p",
    { class: "muted id-name" },
    text,
    " ",
    h("button", { class: "btn", onclick: () => env.go(env.gardenPath) }, tId("在园地里改")),
  );
  void env.mine().then(
    (space) => {
      if (!space) text.textContent = tId("名字：读不到");
      else if (space.name === null) text.textContent = tId("名字：还没有。居民可以在园地里取一个，先到先得。");
      else text.replaceChildren(tId("名字："), h("a", { href: `/@${space.name}` }, `@${space.name}`));
    },
    () => {
      text.textContent = tId("名字：现在连不上本城，读不到");
    },
  );
  return line;
}
