import { cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { EmbassyFace, EmbassyProps } from "../../src/client/face.ts";
import { EmbassyPage } from "../../src/client/page.tsx";
import { embassyStore } from "../../src/client/store.ts";
import type { Embassy, EmbassyCity } from "../../src/model.ts";
import type { EmbassyQuota } from "../../src/quota.ts";
import * as data from "./data.ts";

export interface Shape {
  readonly me?: string;
  readonly sub?: string;
  readonly city?: () => EmbassyCity;
  readonly settled?: boolean;
  readonly keys?: Embassy["keys"];
  readonly apps?: Embassy["apps"];
  readonly services?: Embassy["services"];
  readonly switches?: Embassy["switches"];
  readonly socialAccounts?: Embassy["socialAccounts"];
  readonly socialGrants?: Embassy["socialGrants"];
  readonly socialEntities?: Embassy["socialEntities"];
  readonly socialRead?: Embassy["socialRead"];
  /** The rows being switched now. */
  readonly switching?: ReadonlySet<string>;
  /** What the host said about the city's quotas. */
  readonly quota?: EmbassyQuota;
  /** Actions and page-side parts in place of the made-up ones. */
  readonly over?: Partial<EmbassyProps>;
}

export interface Drawn {
  readonly box: HTMLElement;
  /** What the actions were asked, in order. */
  readonly asked: string[];
  /** Where the page moved to (go). */
  readonly went: string[];
  /** What the page said at its foot (toast), with whether it was bad news. */
  readonly said: (readonly [string, boolean])[];
  /** What the places were drawn with: their names and owner props. */
  readonly places: (readonly [string, object | undefined])[];
}

let mounted: Root | undefined;

/** Lets the page's work and the sheets' settle. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

/** Unmounts the page drawn last. */
export async function unmount(): Promise<void> {
  await act(async () => mounted?.unmount());
  mounted = undefined;
}

/** 大使馆's page over the made-up city, as `me`, at `sub`, with the clock at data.NOW. */
export async function draw({
  me = data.ADA,
  sub = "",
  city = data.city,
  settled = true,
  keys = data.KEYS,
  apps,
  services,
  switches,
  socialAccounts,
  socialGrants,
  socialEntities,
  socialRead,
  switching = new Set(),
  quota = data.QUOTA,
  over = {},
}: Shape = {}): Promise<Drawn> {
  vi.useFakeTimers({ toFake: ["Date"], now: data.NOW });
  const c = city();
  const asked: string[] = [];
  const went: string[] = [];
  const said: (readonly [string, boolean])[] = [];
  const places: (readonly [string, object | undefined])[] = [];
  const note =
    (name: string) =>
    async (...args: unknown[]): Promise<void> =>
      void asked.push(
        [name, ...args.map((a) => (typeof a === "object" && a !== null && "id" in a ? (a as { id: string }).id : String(a)))].join(" "),
      );
  const no = async (): Promise<never> => {
    throw new Error("暂不支持此操作");
  };
  const side: Omit<EmbassyFace, "hooks"> = {
    invite: async () => {
      asked.push("invite");
      return { key: "inv-5", code: `inv-5.${"cd".repeat(32)}` };
    },
    codeOf: async (inv) => (inv.id === "inv-2" ? data.CODE : undefined),
    revoke: note("revoke"),
    admit: note("admit"),
    appoint: note("appoint"),
    vote: note("vote"),
    remove: note("remove"),
    resign: note("resign"),
    edit: note("edit"),
    setAdmit: note("setAdmit"),
    logo: note("logo"),
    setOpen: note("setOpen"),
    setClosed: note("setClosed"),
    setKey: note("setKey"),
    probeKey: note("probeKey"),
    setAppKeys: async (platform, values) => void asked.push(`setAppKeys ${platform} ${JSON.stringify(values)}`),
    setProviderCredentials: async (provider, values) => void asked.push(`setProviderCredentials ${provider} ${JSON.stringify(values)}`),
    probeProvider: note("probeProvider"),
    setRoutes: async (input) => void asked.push(`setRoutes ${JSON.stringify(input)}`),
    saveCustomProvider: async (input) => void asked.push(`saveCustomProvider ${JSON.stringify(input)}`),
    removeCustomProvider: note("removeCustomProvider"),
    setService: note("setService"),
    refreshSocialAccounts: note("refreshSocialAccounts"),
    startSocialAuth: async (platform) => {
      asked.push(`startSocialAuth ${platform}`);
      return { kind: "oauth", url: `https://${platform}.example/oauth`, state: `st-${platform}` };
    },
    createSocialConnectLink: async (platform) => {
      asked.push(`createSocialConnectLink ${platform}`);
      return { state: `st-${platform}`, url: `${location.origin}/.well-known/pol-social/connect/${platform}/st-${platform}` };
    },
    connectSocialAccount: async (platform, input) => void asked.push(`connectSocialAccount ${platform} ${JSON.stringify(input)}`),
    disconnectSocialAccount: async (platform, account) => void asked.push(`disconnectSocialAccount ${platform} ${account}`),
    setSocialGrant: async (input) => void asked.push(`setSocialGrant ${JSON.stringify(input)}`),
    saveSocialEntity: async (input) => {
      asked.push(`saveSocialEntity ${JSON.stringify(input)}`);
      return input.key ?? "e-new";
    },
    removeSocialEntity: async (key) => void asked.push(`removeSocialEntity ${key}`),
    clearSocialReturn: () => void asked.push("clearSocialReturn"),
    openExternal: (url) => void went.push(url),
    decline: no,
    object: no,
    rename: no,
    rekey: no,
    visa: no,
    readQuota: async () => {},
    readQuotaPerson: note("readQuotaPerson"),
    setQuotaLimit: note("setQuotaLimit"),
    resetQuota: note("resetQuota"),
    grantQuota: async (input) => void asked.push(`grantQuota ${JSON.stringify(input)}`),
    revokeQuota: note("revokeQuota"),
    shrink: async () => "",
    origin: () => location.origin,
    host: () => location.host,
    canShare: false,
    share: async () => {},
    copy: async () => true,
    download: () => {},
    lens: (box, onHit) => lens(box, onHit),
    openLink: () => false,
    keys: () => () => {},
  };
  const store = embassyStore().create();
  const props = {
    ...standardKit({
      useCity: hookOf({
        did: data.CITY,
        name: c.name,
        loaded: settled,
        resident: c.members.has(me),
        roles: [],
        ...(c.closed ? { closed: c.closed } : {}),
      }),
      useApps: hookOf([{ id: "e", name: "embassy", title: "大使馆", publisher: "pol", enabled: true }]),
      go: (to: string) => void went.push(to),
      toast: (text: string, bad = false) => void said.push([text, bad]),
    }),
    renderSlot: (name: string, owner?: object) => {
      places.push([name, owner]);
      return null;
    },
    sub,
    useEmbassy: hookOf(
      cell(data.embassy(me, c, keys, settled, services, apps, switches, socialAccounts, socialGrants, socialEntities, socialRead)),
    ),
    useNames: hookOf({ of: data.nameOf, handle: data.handleOf }),
    useProbing: hookOf(new Set<string>() as ReadonlySet<string>),
    useSwitching: hookOf(switching),
    useSocialReturn: hookOf(null),
    useQuota: hookOf(quota),
    useStore: hookOf(store),
    actions: store.actions,
    ...side,
    t: appWords("embassy"),
    ...over,
  } as EmbassyProps;
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () => mounted?.render(<EmbassyPage {...props} />));
  await settle();
  return { box, asked, went, said, places };
}

/** Presses `node`, and lets what follows settle. */
export async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("nothing to press");
  await act(async () => (node as HTMLElement).click());
  await settle();
}

/** The first of `selector` under `box` whose text starts with `starts`. */
export const button = (box: ParentNode, selector: string, starts: string): Element | undefined =>
  [...box.querySelectorAll(selector)].find((b) => (b.textContent ?? "").startsWith(starts));

/** The sheet on top, once it is open. */
export async function sheet(): Promise<Element> {
  await vi.waitFor(() => {
    if (!document.querySelector(".ui-sheet")) throw new Error("no sheet");
  });
  await settle();
  const all = document.querySelectorAll(".ui-sheet");
  return all[all.length - 1] as Element;
}
