import type { MainProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import { Button } from "@pol/ui-kit/button";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Switch } from "@pol/ui-kit/switch";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { type FormEvent, type ReactNode, useState } from "react";
import type { SolaCommandOps } from "../commands.ts";
import type { SolaAccount, SolaBoard, SolaBoardEvent, SolaBoardRead, SolaCity, SolaLayer, SolaRemote } from "../model.ts";
import type { Group, MemberGroup, Peeked } from "../pull.ts";
import { said } from "./common.tsx";
import { clock, dayLabel, wall } from "./lib/ev.ts";
import type { SolaStoreProps } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./sola.css";

export interface Names {
  of(did: string): string;
}

type Acts = Pick<
  SolaCommandOps,
  | "save"
  | "choose"
  | "setRule"
  | "pick"
  | "bindGroup"
  | "unbindGroup"
  | "follow"
  | "unfollow"
  | "skip"
  | "follow2"
  | "autoOn"
  | "autoOff"
  | "linkAccount"
  | "unlinkAccount"
  | "connectWallet"
  | "requestCode"
  | "login"
  | "logout"
  | "retry"
>;

export interface SolaFace extends Acts {
  readonly hooks: {
    readonly layer: Source<SolaLayer>;
    readonly board: Source<SolaBoard>;
    readonly now: Source<number>;
    readonly names: Source<Names>;
  };
  take(c: SolaCity, list: readonly SolaRemote[]): Promise<boolean>;

  group(id: string): Promise<Group | null>;
  searchGroups(q: string): Promise<readonly Group[]>;
  accountGroups(account: SolaAccount | null): Promise<readonly MemberGroup[]>;
  upcoming(gid: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  between(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  month(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  peek(id: string): Promise<Peeked | null>;
  tagsOf(gid: string): Promise<readonly string[]>;

  readonly origin: string;
  readonly host: string;
  ours(url: string): boolean;
  copy(text: string): Promise<boolean>;
}

export type SolaProps = MainProps<SolaFace, "sola">;
export type SolaPageProps = SolaProps & SolaStoreProps;
export type T = SolaProps["t"];

const zoneOk = (tz: string): boolean => {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const whenOf = (e: Pick<SolaBoardEvent, "start" | "tz">): string => {
  const tz = zoneOk(e.tz) ? e.tz : "";
  const w = wall(e.start, tz);
  return `${dayLabel(w)} ${clock(w)}${tz ? zoneSuffix(tz, e.start) : ""}`;
};

export function SolaPage({
  useBoard,
  useCity,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  save,
  choose,
  t,
}: SolaPageProps): ReactNode {
  const may = useBoard((b) => b.may);
  const read = useBoard((b) => b.read);
  const served = useBoard((b) => b.served);
  const ready = useCity((c) => c.loaded);
  const city = useCity((c) => (c.did ? c.name : ""));
  const closed = useCity((c) => c.closed !== undefined);
  const title = useApps((apps) => apps.find((a) => a.name === "sola")?.title ?? "sola");
  const plain = (
    <PageBar title={title} picture={<Picture art="layers" title={title} />} back={{ label: t("Back to Home"), go: () => go("/") }} />
  );
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "layers" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame sl-frame">
      {bar}
      {line}
      <div className="sl-page">
        {city ? (
          <header className="sl-top">
            <span className="sl-city" dir="auto">
              {city}
            </span>
          </header>
        ) : null}
        <main className="sl-main">
          {!may && ready ? (
            <EmptyState
              title={t("Only coordinators and curators can choose what’s posted.")}
              action={<Button onClick={() => go("/")}>{t("Back to Home")}</Button>}
            />
          ) : may && read ? (
            <>
              {closed ? <Bound read={read} t={t} /> : <Bind read={read} save={save} useStore={useStore} actions={actions} t={t} />}
              <Events read={read} served={served} closed={closed} choose={choose} t={t} />
            </>
          ) : (
            <SectionSkeleton variant="cards" rows={2} label={title} />
          )}
        </main>
      </div>
    </div>
  );
}

function Bound({ read, t }: { readonly read: SolaBoardRead; readonly t: T }): ReactNode {
  return (
    <div className="sl-card sl-bind">
      <div className="sl-field">
        <span>{t("Group to post to")}</span>
        <b className="sl-group-name" dir="auto">
          {read.group}
        </b>
      </div>
      <p className="sl-quiet sl-closed">{t("This city has closed. You can no longer change what it posts.")}</p>
    </div>
  );
}

function Bind({
  read,
  save,
  useStore,
  actions,
  t,
}: {
  readonly read: SolaBoardRead;
  readonly save: SolaProps["save"];
  readonly useStore: SolaPageProps["useStore"];
  readonly actions: SolaPageProps["actions"];
  readonly t: T;
}): ReactNode {
  const dirty = useStore((s) => s.dirty);
  const draftGroup = useStore((s) => s.draftGroup);
  const draftOn = useStore((s) => s.draftOn);
  const group = dirty ? draftGroup : read.group;
  const on = dirty ? draftOn : read.on;
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!group.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await save(group, on);
      actions.resetBind();
      setSaved(true);
    } catch (err) {
      setError(said(err));
    }
    setBusy(false);
  };
  return (
    <form className="sl-card sl-bind" onSubmit={go}>
      <label className="sl-field">
        <span>{t("Group to post to")}</span>
        <input
          className="field"
          value={group}
          dir="auto"
          onChange={(e) => {
            actions.editBind(e.target.value, on);
            setSaved(false);
          }}
        />
      </label>
      <div className="sl-line">
        <label htmlFor="sl-bind-on">{t("Also post to Social Layer")}</label>
        <Switch
          id="sl-bind-on"
          checked={on}
          onCheckedChange={(v) => {
            actions.editBind(group, v);
            setSaved(false);
          }}
        />
      </div>
      <div className="sl-save">
        {saved ? <span className="sl-ok">{t("Saved")}</span> : null}
        <button type="submit" className="btn primary" disabled={busy || !group.trim()}>
          {t("Save")}
        </button>
      </div>
      {error ? (
        <p className="say bad" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function Events({
  read,
  served,
  closed,
  choose,
  t,
}: {
  readonly read: SolaBoardRead;
  readonly served: boolean;
  readonly closed: boolean;
  readonly choose: SolaProps["choose"];
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const flip = (e: SolaBoardEvent, send: boolean) => async (): Promise<void> => {
    setBusy(e.id);
    setError("");
    try {
      await choose(e.id, send);
    } catch (err) {
      setError(said(err));
    }
    setBusy("");
  };
  const { events } = read;
  return (
    <section className="sl-card sl-events">
      {served ? null : <p className="sl-quiet">{t("This server doesn’t have Social Layer Outbox turned on.")}</p>}
      {error ? (
        <p className="say bad" role="alert">
          {error}
        </p>
      ) : null}
      {events.length ? (
        <>
          <h2>{t("{n, plural, one {# upcoming} other {# upcoming}}", { n: events.length })}</h2>
          <ul className="sl-evs">
            {events.map((e) => (
              <li key={e.id}>
                <div className="sl-ev">
                  {closed ? (
                    <span className="sl-ev-t">
                      <b dir="auto">{e.title || t("No name")}</b>
                      <span>{whenOf(e)}</span>
                    </span>
                  ) : (
                    <label className="sl-ev-t" htmlFor={`sl-ev-${e.id}`}>
                      <b dir="auto">{e.title || t("No name")}</b>
                      <span>{whenOf(e)}</span>
                    </label>
                  )}
                  {closed ? null : (
                    <span className="sl-ev-go">
                      <span>{t("Post", { $ctx: "Switch: this city posts this event to Social Layer" })}</span>
                      <Switch
                        id={`sl-ev-${e.id}`}
                        aria-label={t("Post", { $ctx: "Switch: this city posts this event to Social Layer" })}
                        checked={e.send}
                        disabled={busy !== ""}
                        onCheckedChange={(v) => void flip(e, v)()}
                      />
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="sl-quiet">{t("No events to post yet")}</p>
      )}
    </section>
  );
}
