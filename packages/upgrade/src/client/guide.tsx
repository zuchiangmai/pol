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

import type { EntryProps, MainProps, Source, SourceHook } from "@pol/ui";
import { type ReactNode, useEffect, useRef } from "react";
import type { GuideModel, GuideSnapshot } from "../guide.ts";
import type { Step, StepId } from "../model.ts";
import { labelOf } from "../old.ts";
import { IdentityScreen } from "./identity.tsx";
import { KeyScreen } from "./key.tsx";
import { type Flight, markOf, PersonMark } from "./mark.tsx";
import { MigrateScreen } from "./migrate.tsx";
import { NameScreen } from "./name.tsx";
import { Page } from "./page.tsx";
import { TakenScreen } from "./taken.tsx";
import type { UpgradeWords } from "./words.ts";

/** What the guide is given: the model's snapshot as a hook, its actions, a way to the shell's pages, and where it is. */
export interface UpgradeGuideProps {
  /** The guide's snapshot (the model's source `guide`), read through a selector. */
  readonly useGuide: SourceHook<GuideSnapshot>;
  readonly words: UpgradeWords;
  readonly readKey: GuideModel["readKey"];
  readonly begin: GuideModel["begin"];
  readonly checkName: GuideModel["checkName"];
  readonly setName: GuideModel["setName"];
  /** Moves to one of the shell's pages, by its address. */
  readonly go: (address: string) => void;
  /** Enters the desktop with persistent storage once the upgrade is done; falls back to `go("/")`. */
  readonly enter?: () => void;
  readonly renderFactorySlot?: MainProps<object>["renderFactorySlot"];
  /** Where in itself the page is: "" at /upgrade, "key" at /upgrade/key. */
  readonly sub: string;
}

/** What the guide's registration hands it (index.ts): the model's source, injected translation domains, and its actions. */
export interface GuideFace {
  readonly hooks: { readonly guide: Source<GuideSnapshot> };
  readonly words: UpgradeWords;
  readonly readKey: GuideModel["readKey"];
  readonly begin: GuideModel["begin"];
  readonly checkName: GuideModel["checkName"];
  readonly setName: GuideModel["setName"];
  readonly enter?: () => void;
}

/** The guide as it stands in `main`: re-renders via its registered locale without remounting on language change. */
export function UpgradePage({
  useGuide,
  words,
  readKey,
  begin,
  checkName,
  setName,
  enter,
  renderFactorySlot,
  go,
  sub,
  t,
}: EntryProps<"main", GuideFace, never, "pol-upgrade">): ReactNode {
  return (
    <div className="ui-root">
      <UpgradeGuide
        useGuide={useGuide}
        words={{ ...words, upgrade: t }}
        readKey={readKey}
        begin={begin}
        checkName={checkName}
        setName={setName}
        {...(enter ? { enter } : {})}
        renderFactorySlot={renderFactorySlot}
        go={go}
        sub={sub}
      />
    </div>
  );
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
      const asking = (name?.state === "waiting" || name?.state === "running") && ASKS.has(name.detail.why ?? "");
      return { at: asking ? "name" : "migrate" };
    }
  }
  if (s.found === undefined) return { at: "blank" };
  const people = typed ? [typed] : s.found;
  // Nothing of V0.2 in this browser: the way in is the old recovery key.
  return people.length === 0 ? { at: "key" } : { at: "identity", people, typed: typed !== undefined };
}

export function UpgradeGuide({
  useGuide,
  words,
  readKey,
  begin,
  checkName,
  setName,
  enter,
  renderFactorySlot,
  go,
  sub,
}: UpgradeGuideProps): ReactNode {
  const snapshot = useGuide((s) => s);
  const flight = useRef<Flight | undefined>(undefined);

  // A did:zu made while the guide is open: its recovery key is saved before anything else (the identity side's
  // three screens). One that was there when the guide opened has been through them, or is reminded on the desktop.
  const identity = stepOf(snapshot, "identity");
  const made = identity?.state === "done" && identity.detail.made === true;
  const before = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = made;
    if (was === false && made) go("/new/key");
  }, [made, go]);

  const screen = screenOf(sub, snapshot);
  const home = { label: words.os("返回桌面"), go: () => go("/") };
  const title = words["pol-identity"]("升级你的身份");
  const old = snapshot.old;
  // Once the old identity has its did:zu the person's mark is that DID's, the one the desktop draws; the card of
  // 升级你的身份, before there is one, shows the old identity's.
  const mark = old ? <PersonMark value={identity?.detail.did ?? markOf(old.id)} size={24} slot="bar" flight={flight} /> : undefined;

  if (screen.at === "key") {
    const read = (text: string) => readKey(text);
    // At its own address it is a step of 登录; at /upgrade it stands in for the page, which has nothing else to show.
    if (sub === "key") {
      return (
        <Page
          title={words.kernel("登录")}
          back={{ label: words.os("返回"), go: () => go("/receive") }}
          stepBack
          {...(renderFactorySlot ? { renderFactorySlot } : {})}
        >
          <KeyScreen read={read} found={() => go("/upgrade")} words={words} />
        </Page>
      );
    }
    return (
      <Page title={title} back={home} {...(renderFactorySlot ? { renderFactorySlot } : {})}>
        <KeyScreen read={read} found={() => go("/upgrade")} words={words} />
      </Page>
    );
  }
  if (screen.at === "identity") {
    const unchecked = identity?.detail.why === "unchecked";
    return (
      <Page
        title={title}
        back={screen.typed ? { label: words.os("返回"), go: () => go("/upgrade/key") } : home}
        stepBack={screen.typed}
        {...(renderFactorySlot ? { renderFactorySlot } : {})}
      >
        <IdentityScreen
          people={screen.people}
          {...(old && snapshot.outcome === "wait" ? { waits: { id: old.id, unchecked } } : {})}
          begin={(id) => begin(id)}
          registering={identity?.state === "running" && identity.detail.registering === true}
          flight={flight}
          words={words}
        />
      </Page>
    );
  }
  if (screen.at === "taken") {
    return (
      <Page title={title} back={home} {...(renderFactorySlot ? { renderFactorySlot } : {})}>
        <TakenScreen name={old ? labelOf(old) : ""} go={go} words={words} />
      </Page>
    );
  }
  if (screen.at === "name") {
    const detail = stepOf(snapshot, "name")?.detail;
    const refused = detail?.tried !== undefined && (detail.why === "taken" || detail.why === "bad") ? detail.why : undefined;
    return (
      <Page title={title} back={home} mark={mark} {...(renderFactorySlot ? { renderFactorySlot } : {})}>
        <NameScreen
          give={(name) => setName(name)}
          check={(name) => checkName(name)}
          {...(refused ? { refused, ...(detail?.tried === undefined ? {} : { tried: detail.tried }) } : {})}
          words={words}
        />
      </Page>
    );
  }
  if (screen.at === "migrate") {
    const records = stepOf(snapshot, "records");
    const settledDone =
      snapshot.steps.length > 0 && snapshot.steps.every((s) => s.state === "done") && (records?.detail.sending ?? 0) === 0;
    return (
      <Page title={title} back={home} mark={mark} {...(renderFactorySlot ? { renderFactorySlot } : {})}>
        <MigrateScreen steps={snapshot.steps} leave={() => (settledDone && enter ? enter() : go("/"))} words={words} />
      </Page>
    );
  }
  return <Page title={title} back={home} {...(renderFactorySlot ? { renderFactorySlot } : {})} />;
}
