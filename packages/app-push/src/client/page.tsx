import type { PublishedStatus } from "@pol/device";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import type { Push, PushApp } from "../model.ts";
import { BLANK, type PushProps } from "./draft.ts";
import { draftOf, EditForm, NewForm } from "./form.tsx";
import { AppIcon, Err, Tag } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./push.css";

export { type PushFace, type PushProps, pushFace, pushStore } from "./draft.ts";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function PushPage(props: PushProps): ReactNode {
  const { usePush, useMe, useCity, useStore, actions, renderFactorySlot, go, t, words } = props;
  const push = usePush((p) => p);
  const me = useMe((m) => m.did);
  const closed = useCity((c) => c.closed !== undefined);
  const screen = useStore((s) => s.screen);
  const activeApp = screen.kind === "app" || screen.kind === "edit" ? push.apps.find((x) => x.id === screen.id) : undefined;
  const stepBack: string | (() => void) =
    screen.kind === "list" ? "/workshop" : () => actions.open(screen.kind === "edit" ? { kind: "app", id: screen.id } : { kind: "list" });
  const subTitle = screen.kind === "new" ? t("New App") : screen.kind === "edit" && activeApp ? activeApp.latest.title : undefined;
  const title = t("Publish");
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={{
        label: words.os("Back"),
        go: () => (typeof stepBack === "string" ? (props.up ? props.up(stepBack) : go(stepBack)) : stepBack()),
      }}
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    { title, ...(subTitle ? { subTitle } : {}), picture: { art: "stoa", ground: "kiln" }, goBack: stepBack },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="app push">
      {bar}
      {line}
      {push.city ? (
        <Screen {...props} push={push} me={me} closed={closed} />
      ) : (
        <p className="empty">{t("This device isn’t part of a city yet.")}</p>
      )}
    </div>
  );
}

type Shown = PushProps & { readonly push: Push; readonly me: string | undefined; readonly closed: boolean };

const mayPublish = ({ push, me }: Pick<Shown, "push" | "me">): boolean => push.resident || me === undefined;

function Screen(props: Shown): ReactNode {
  const { useStore, push, me, closed } = props;
  const screen = useStore((s) => s.screen);
  if (screen.kind === "new" && mayPublish(props) && !closed) return <NewForm {...props} me={me} />;
  if (screen.kind === "app" || screen.kind === "edit") {
    const a = push.apps.find((x) => x.id === screen.id);
    if (a && screen.kind === "edit" && a.status === "published" && !closed) return <EditForm {...props} app={a} />;
    if (a) return <AppPage {...props} app={a} />;
  }
  return <List {...props} />;
}

function Bar({ children }: Pick<Shown, "push" | "t" | "words"> & { readonly children?: ReactNode }): ReactNode {
  if (!children) return null;
  return (
    <div className="bar">
      <div className="acts">{children}</div>
    </div>
  );
}

function List(props: Shown): ReactNode {
  const { push, actions, closed, t, words } = props;
  const may = mayPublish(props) && !closed;
  const openNew = (): void => {
    if (may) actions.start({ kind: "new" }, BLANK);
  };
  const here = push.label === "本城" || push.label === "This city" ? t("This city") : push.label;
  const newButton = (can: boolean): ReactNode => (
    <button type="button" className={can ? "btn accent" : "btn"} disabled={!can} onClick={openNew}>
      <Icon name="i-plus" />
      {t("New App")}
    </button>
  );
  const bar = (
    <Bar push={push} t={t} words={words}>
      {may && push.apps.length > 0 ? newButton(true) : null}
    </Bar>
  );
  if (!may && !closed && push.loaded && !push.error)
    return (
      <>
        {bar}
        <div className="empty">
          <b>{words.garden("Only residents of {city} can publish.", { city: here })}</b>
          {newButton(false)}
        </div>
      </>
    );
  if (push.apps.length === 0)
    return (
      <>
        {bar}
        <Err text={push.error} />
        {!push.loaded || push.error ? (
          <p className="empty">…</p>
        ) : (
          <div className="empty">
            <b>{t("No published apps yet.")}</b>
            {may ? newButton(true) : null}
          </div>
        )}
      </>
    );
  return (
    <>
      {bar}
      <Err text={push.error} />
      <div className="list">
        <div className="li head">
          <span />
          <span>{words.hall("Apps")}</span>
          <span>{words.kiln("Version")}</span>
          <span>{t("Updated")}</span>
          <span>{words.events("Status")}</span>
          <span />
        </div>
        {push.apps.map((a) => (
          <button type="button" key={a.id} className="li" onClick={() => actions.open({ kind: "app", id: a.id })}>
            <AppIcon icon={a.latest.icon} color={a.latest.color} size="sm" />
            <span className="name">
              <b>{a.latest.title}</b>
              <span className="sn">{a.name}</span>
            </span>
            <span className="ver">{a.latest.version}</span>
            <span className="when">{fmt.ago(a.latest.at)}</span>
            <span className="state">
              <Tag status={a.status} t={t} words={words} />
              <Unsent pending={a.pending} />
            </span>
            <span className="go">
              <Icon name="i-right" />
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function Fact({ k, v, mono = false }: { readonly k: string; readonly v: string; readonly mono?: boolean }): ReactNode {
  return (
    <div className="fact">
      <span className="k">{k}</span>
      <span className={mono ? "v mono" : "v"}>{v}</span>
    </div>
  );
}

function AppPage(props: Shown & { readonly app: PushApp }): ReactNode {
  const { app: a, push, actions, withdraw, closed, t, words, host } = props;
  const [error, setError] = useState<string | undefined>(undefined);
  const l = a.latest;
  const status: PublishedStatus = a.status;
  const here = push.label === "本城" || push.label === "This city" ? t("This city") : push.label;
  const versions = a.versions.filter((x, i, all) => all.findIndex((y) => y.version === x.version) === i);
  const flip = (): void => {
    setError(undefined);
    void withdraw(a.id, status !== "withdrawn").catch((err: unknown) => setError(said(err)));
  };
  return (
    <>
      <div className="hero">
        <AppIcon icon={l.icon} color={l.color} size="xl" />
        <div className="name">
          <h3>{l.title}</h3>
          <span className="state">
            <Tag status={status} t={t} words={words} />
            <Unsent pending={a.pending} />
          </span>
        </div>
        <div className="acts">
          {status !== "takenDown" && !closed ? (
            <Menu
              trigger={
                <button type="button" className="btn ghost" title={words.embassy("More")} aria-label={words.embassy("More")}>
                  <Icon name="i-more" />
                </button>
              }
              items={[{ label: status === "withdrawn" ? words.garden("Publish Again") : t("Withdraw"), onSelect: flip }]}
            />
          ) : null}
          {status === "published" ? (
            <>
              <a className="btn" href={`/workshop/app/${a.id}`}>
                {t("View in Workshop")}
              </a>
              {closed ? null : (
                <>
                  <button type="button" className="btn" onClick={() => actions.start({ kind: "edit", id: a.id }, draftOf(a, false))}>
                    {words.podcast("Edit", { $ctx: "edit details button" })}
                  </button>
                  <button type="button" className="btn accent" onClick={() => actions.start({ kind: "edit", id: a.id }, draftOf(a, true))}>
                    <Icon name="i-up" />
                    {t("New Version")}
                  </button>
                </>
              )}
            </>
          ) : null}
        </div>
      </div>
      {closed && status !== "takenDown" ? <p className="muted">{t("This city has closed. This app can’t be changed anymore.")}</p> : null}
      {status === "takenDown" ? <Err text={t("Unpublished by this city. New versions can’t be published.")} /> : null}
      <Err text={error} />
      <div className="facts">
        <Fact k={words.garden("URL")} v={`${host}/${a.name}`} mono />
        <Fact k={words.os("Current version")} v={l.version} />
        <Fact k={t("First published")} v={fmt.ago(a.first)} />
        <Fact k={words.kiln("Workshop")} v={here} />
      </div>
      <div className="fld">
        <span className="cap">{words.kiln("Version")}</span>
        <div className="versions">
          {versions.map((x, i) => (
            <div className="ver" key={x.cid}>
              <b>{x.version}</b>
              <span>{x.notes}</span>
              <span className="when">{i === 0 ? t("{ago} · current", { ago: fmt.ago(x.at) }) : fmt.ago(x.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
