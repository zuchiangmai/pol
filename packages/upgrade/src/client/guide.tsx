// The upgrade's guide: the one page a person from V0.2 walks through to go on
// as themselves, at /upgrade, with the old recovery key at /upgrade/key. Which
// screen is drawn follows from where in itself the page is (`sub`) and from
// the model's snapshot (../guide.ts), never from what was pressed before, so
// the page opened again later, or on another day, shows where the upgrade
// stands:
//
//   key        输入旧版的恢复密钥 (key.tsx)
//   identity   升级你的身份: the old identity on its card (identity.tsx)
//   name       名字, for someone the city asks for one (name.tsx)
//   migrate    正在迁移, then 迁移完成 (migrate.tsx)
//   taken      这个身份已经升级 (taken.tsx)
//
// The three screens that save a new identity's recovery key are the identity
// side's own (/new/key): the guide goes there when a did:zu is made while it
// is open, and the shell comes back here afterwards.

import type { ViewOs } from "@pol/ui";
import { domain } from "@pol/ui/words";
import { type ReactNode, useEffect, useRef } from "react";
import type { GuideApi, GuideSnapshot } from "../guide.ts";
import type { Step, StepId } from "../model.ts";
import { labelOf } from "../old.ts";
import { IdentityScreen } from "./identity.tsx";
import { KeyScreen } from "./key.tsx";
import { type Flight, markOf, PersonMark } from "./mark.tsx";
import { MigrateScreen } from "./migrate.tsx";
import { NameScreen } from "./name.tsx";
import { Page } from "./page.tsx";
import { TakenScreen } from "./taken.tsx";
import { useGuide } from "./use-guide.ts";

const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tOs = domain("os");

/** What the React layer gives a view (packages/ui views/types.ts), as far as the guide uses it. */
export interface UpgradeGuideProps {
  /** The shell: `go` moves to one of its pages, by the address without its first slash. */
  readonly os: Pick<ViewOs, "go">;
  /** The guide's model. */
  readonly api: GuideApi;
  /** Where in itself the page is: "" at /upgrade, "key" at /upgrade/key. */
  readonly sub: string;
}

/** One step of a snapshot. */
const stepOf = <Id extends StepId>(snapshot: GuideSnapshot, id: Id): Extract<Step, { readonly id: Id }> | undefined =>
  snapshot.steps.find((s): s is Extract<Step, { readonly id: Id }> => s.id === id);

/** The reasons the name step asks the person for a name (the others wait for the city). */
const ASKS: ReadonlySet<string> = new Set(["none", "taken", "bad"]);

type Screen =
  | { readonly at: "blank" | "key" | "name" | "migrate" | "taken" }
  | { readonly at: "identity"; readonly people: NonNullable<GuideSnapshot["found"]>; readonly typed: boolean };

/** Which screen the address and the snapshot ask for. */
function screenOf(sub: string, s: GuideSnapshot): Screen {
  if (sub === "key") return { at: "key" };
  // An old recovery key read on this page speaks for the identity it gave, whatever was begun before.
  const typed = s.found?.find((f) => f.typed);
  if (typed === undefined || typed.id === s.old?.id) {
    const identity = stepOf(s, "identity");
    // The upgrade stopped for want of the old key, which is never kept (the page was loaded again): it is asked for.
    if (typed === undefined && identity?.state === "waiting" && identity.detail.why === "old-key") return { at: "key" };
    if (s.outcome === "taken") return { at: "taken" };
    if (s.old !== undefined && (s.outcome === "new" || s.outcome === "same")) {
      const name = stepOf(s, "name");
      return { at: name?.state === "waiting" && ASKS.has(name.detail.why ?? "") ? "name" : "migrate" };
    }
  }
  if (s.found === undefined) return { at: "blank" };
  const people = typed ? [typed] : s.found;
  // Nothing of V0.2 in this browser: the way in is the old recovery key.
  return people.length === 0 ? { at: "key" } : { at: "identity", people, typed: typed !== undefined };
}

export function UpgradeGuide({ os, api, sub }: UpgradeGuideProps): ReactNode {
  const snapshot = useGuide(api);
  const flight = useRef<Flight | undefined>(undefined);
  const go = (path: string): void => os.go(path);

  // A did:zu made while the guide is open: its recovery key is saved before anything else (the identity side's
  // three screens). One that was there when the guide opened has been through them, or is reminded on the desktop.
  const identity = stepOf(snapshot, "identity");
  const made = identity?.state === "done" && identity.detail.made === true;
  const before = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = made;
    if (was === false && made) os.go("new/key");
  }, [made, os]);

  const screen = screenOf(sub, snapshot);
  const home = { label: tOs("返回桌面"), go: () => go("") };
  const title = tId("升级你的身份");
  const old = snapshot.old;
  // Once the old identity has its did:zu the person's mark is that DID's, the one the desktop draws; the card of
  // 升级你的身份, before there is one, shows the old identity's.
  const mark = old ? <PersonMark value={identity?.detail.did ?? markOf(old.id)} size={24} slot="bar" flight={flight} /> : undefined;

  if (screen.at === "key") {
    const read = (text: string) => api.readKey(text);
    // At its own address it is a step of 登录; at /upgrade it stands in for the page, which has nothing else to show.
    if (sub === "key") {
      return (
        <Page title={tKernel("登录")} back={{ label: tOs("返回"), go: () => go("receive") }}>
          <KeyScreen read={read} found={() => go("upgrade")} />
        </Page>
      );
    }
    return (
      <Page title={title} back={home}>
        <KeyScreen read={read} found={() => go("upgrade")} />
      </Page>
    );
  }
  if (screen.at === "identity") {
    const unchecked = identity?.detail.why === "unchecked";
    return (
      <Page title={title} back={screen.typed ? { label: tOs("返回"), go: () => go("upgrade/key") } : home}>
        <IdentityScreen
          people={screen.people}
          {...(old && snapshot.outcome === "wait" ? { waits: { id: old.id, unchecked } } : {})}
          begin={(id) => api.begin(id)}
          registering={identity?.state === "running" && identity.detail.registering === true}
          flight={flight}
        />
      </Page>
    );
  }
  if (screen.at === "taken") {
    return (
      <Page title={title} back={home}>
        <TakenScreen name={old ? labelOf(old) : ""} go={go} />
      </Page>
    );
  }
  if (screen.at === "name") {
    return (
      <Page title={title} back={home} mark={mark}>
        <NameScreen give={(name) => api.setName(name)} />
      </Page>
    );
  }
  if (screen.at === "migrate") {
    return (
      <Page title={title} back={home} mark={mark}>
        <MigrateScreen steps={snapshot.steps} leave={() => go("")} />
      </Page>
    );
  }
  return <Page title={title} back={home} />;
}
