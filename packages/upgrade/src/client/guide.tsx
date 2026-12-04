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
  /** Steps one hierarchy level up toward `fallback`. */
  readonly up?: (fallback?: string) => void;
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
  up,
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
        {...(up ? { up } : {})}
        sub={sub}
      />
    </div>
  );
}

const stepOf = <Id extends StepId>(snapshot: GuideSnapshot, id: Id): Extract<Step, { readonly id: Id }> | undefined =>
  snapshot.steps.find((s): s is Extract<Step, { readonly id: Id }> => s.id === id);

const ASKS: ReadonlySet<string> = new Set(["none", "taken", "bad"]);

type Screen =
  | { readonly at: "blank" | "key" | "name" | "migrate" | "taken" }
  | { readonly at: "identity"; readonly people: NonNullable<GuideSnapshot["found"]>; readonly typed: boolean };

function screenOf(sub: string, s: GuideSnapshot): Screen {
  if (sub === "key") return { at: "key" };
  const typed = s.found?.find((f) => f.typed);
  if (typed === undefined || typed.id === s.old?.id) {
    const identity = stepOf(s, "identity");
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
  up,
  sub,
}: UpgradeGuideProps): ReactNode {
  const snapshot = useGuide((s) => s);
  const flight = useRef<Flight | undefined>(undefined);

  const identity = stepOf(snapshot, "identity");
  const made = identity?.state === "done" && identity.detail.made === true;
  const before = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = made;
    if (was === false && made) go("/new/key");
  }, [made, go]);

  const screen = screenOf(sub, snapshot);
  const home = { label: words.os("Back to Home"), go: () => go("/") };
  const title = words["pol-identity"]("Upgrade Your Identity");
  const old = snapshot.old;
  const mark = old ? <PersonMark value={identity?.detail.did ?? markOf(old.id)} size={24} slot="bar" flight={flight} /> : undefined;

  if (screen.at === "key") {
    const read = (text: string) => readKey(text);
    if (sub === "key") {
      return (
        <Page
          title={words.kernel("Sign In")}
          back={{ label: words.os("Back"), go: () => (up ? up("/receive") : go("/receive")) }}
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
        back={screen.typed ? { label: words.os("Back"), go: () => (up ? up("/upgrade/key") : go("/upgrade/key")) } : home}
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
    const leaveNow = () => (settledDone && enter ? enter() : go("/"));
    return (
      <Page
        title={title}
        back={{ label: words.os("Back to Home"), go: leaveNow }}
        mark={mark}
        {...(renderFactorySlot ? { renderFactorySlot } : {})}
      >
        <MigrateScreen steps={snapshot.steps} leave={leaveNow} words={words} />
      </Page>
    );
  }
  return <Page title={title} back={home} {...(renderFactorySlot ? { renderFactorySlot } : {})} />;
}
