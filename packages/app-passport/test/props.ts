import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PassportProps } from "../src/client/booklet.tsx";
import type { Booklet, HeldVisaInvite, Took, VisaPage, Wanted } from "../src/model.ts";
import * as data from "./screens/data.ts";

export interface Shape {
  readonly cities?: readonly VisaPage[];
  readonly guest?: boolean;
  readonly name?: string;
  readonly took?: Took;
  readonly wide?: boolean;
  readonly wanted?: Wanted | null;
  readonly held?: HeldVisaInvite | null;
}

const t = domain("pol-passport");
const words = {
  passport: domain("passport"),
  os: domain("os"),
  kernel: domain("kernel"),
};

export function props(
  { cities = data.CITIES, guest = false, name = data.HOLDER.name, took, wide = false, wanted = null, held = null }: Shape,
  over: Partial<PassportProps> = {},
): PassportProps {
  const booklet: Booklet = {
    holder: guest ? { did: undefined, name: "" } : { did: data.HOLDER.did, name },
    pages: cities,
    now: guest ? 0 : cities.filter((p) => p.kind === "past").length,
  };
  return {
    ...standardKit(),
    renderSlot: (() => null) as PassportProps["renderSlot"],
    sub: "",
    useBooklet: hookOf(booklet),
    useWanted: hookOf(wanted),
    useHeld: hookOf(held),
    words,
    code: async () => data.CODE,
    claim: async () => {},
    settle: async () => {},
    ask: async () => {},
    take: async () => took ?? { kind: "no", why: "此码无效" },
    turned: async () => {},
    measure: (_box, fit) => {
      fit(wide ? 1440 : 0, window.innerHeight);
      return () => {};
    },
    arrows: () => () => {},
    sideways: () => () => {},
    calm: () => false,
    lens: () => () => {},
    t: (s, v) => t(s, v),
    ...over,
  };
}
