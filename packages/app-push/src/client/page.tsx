// 出品's page (apps/web/design/push-ui.html), at /push. Its bar says 出品
// and the city, with the way back to the desktop; under it one of four
// screens, as the page's store says (draft.ts): the person's apps; a new
// app's form; one app's page, with its versions; and the form for a change to it.
// One thing is pol's: an app whose latest record the city's host has not
// kept yet says so (Unsent), as every record written offline does. In a
// closed city (zumind 0184) the apps are shown and nothing is written: no
// form, no 新应用, 编辑, 发新版本 or 撤下.
//
// Every component here is given props and nothing else: the model's source
// as a hook (usePush), the store's state and actions, the actions of the
// model, and `t` and the other domains' words.

import type { PublishedStatus } from "@pol/device";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import type { Push, PushApp } from "../model.ts";
import { BLANK } from "./draft.ts";
import type { PushProps } from "./face.ts";
import { Crumb, draftOf, EditForm, NewForm } from "./form.tsx";
import { AppIcon, Err, Tag } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./push.css";

export type { PushFace, PushProps } from "./face.ts";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function PushPage(props: PushProps): ReactNode {
  const { usePush, useMe, useCity, renderFactorySlot, go, t, words } = props;
  const push = usePush((p) => p);
  const me = useMe((m) => m.did);
  // Every form and button here signs a record to the city (app/listing, app/withdrawal), which a closed city takes no more.
  const closed = useCity((c) => c.closed !== undefined);
  const title = t("出品");
  const plain = <PageBar title={title} picture={null} back={{ label: words.os("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "stoa", ground: "kiln" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="app push">
      {bar}
      {line}
      {push.city ? <Screen {...props} push={push} me={me} closed={closed} /> : <p className="empty">{t("这台设备还不属于哪座城。")}</p>}
    </div>
  );
}

type Shown = PushProps & { readonly push: Push; readonly me: string | undefined; readonly closed: boolean };

/**
 * Whether the person may start a new app: a resident, or someone with no identity yet, whom the store asks for one
 * when they publish (store/no-identity) and refuses until they have one; the form says so as it says any refusal.
 */
const mayPublish = ({ push, me }: Pick<Shown, "push" | "me">): boolean => push.resident || me === undefined;

function Screen(props: Shown): ReactNode {
  const { useStore, push, me, closed } = props;
  const screen = useStore((s) => s.screen);
  // A form left open when the city closed is not drawn; what was typed stays in the store.
  if (screen.kind === "new" && mayPublish(props) && !closed) return <NewForm {...props} me={me} />;
  if (screen.kind === "app" || screen.kind === "edit") {
    const a = push.apps.find((x) => x.id === screen.id);
    if (a && screen.kind === "edit" && a.status === "published" && !closed) return <EditForm {...props} app={a} />;
    if (a) return <AppPage {...props} app={a} />;
  }
  return <List {...props} />;
}

/** The page's own action bar (e.g. 新建应用), under the city bar. */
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
  const here = push.label === "本城" ? t("本城") : push.label;
  const newButton = (can: boolean): ReactNode => (
    <button type="button" className={can ? "btn accent" : "btn"} disabled={!can} onClick={openNew}>
      <Icon name="i-plus" />
      {t("新应用")}
    </button>
  );
  // The empty states carry their own 新应用 button.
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
          <b>{words.garden("仅{city}居民可发布", { city: here })}</b>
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
            <b>{t("你还没有发布应用")}</b>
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
          <span>{words.hall("应用")}</span>
          <span>{words.kiln("版本")}</span>
          <span>{t("更新")}</span>
          <span>{words.events("状态")}</span>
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
  const here = push.label === "本城" ? t("本城") : push.label;
  // A change of details is written as the same version again: each version is listed once, as it last stood.
  const versions = a.versions.filter((x, i, all) => all.findIndex((y) => y.version === x.version) === i);
  const flip = (): void => {
    setError(undefined);
    void withdraw(a.id, status !== "withdrawn").catch((err: unknown) => setError(said(err)));
  };
  return (
    <>
      <Crumb text={t("出品")} onClick={() => actions.open({ kind: "list" })} />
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
                <button type="button" className="btn ghost" title={words.embassy("更多")} aria-label={words.embassy("更多")}>
                  <Icon name="i-more" />
                </button>
              }
              items={[{ label: status === "withdrawn" ? words.garden("重新发布") : t("撤下"), onSelect: flip }]}
            />
          ) : null}
          {status === "published" ? (
            <>
              <a className="btn" href={`/workshop/app/${a.id}`}>
                {t("在工坊查看")}
              </a>
              {closed ? null : (
                <>
                  <button type="button" className="btn" onClick={() => actions.start({ kind: "edit", id: a.id }, draftOf(a, false))}>
                    {words.podcast("编辑")}
                  </button>
                  <button type="button" className="btn accent" onClick={() => actions.start({ kind: "edit", id: a.id }, draftOf(a, true))}>
                    <Icon name="i-up" />
                    {t("发新版本")}
                  </button>
                </>
              )}
            </>
          ) : null}
        </div>
      </div>
      {closed && status !== "takenDown" ? <p className="muted">{t("这座城已关闭，不能再更改这个应用。")}</p> : null}
      {status === "takenDown" ? <Err text={t("已被本城下架，不能发新版本")} /> : null}
      <Err text={error} />
      <div className="facts">
        <Fact k={words.garden("网址")} v={`${host}/${a.name}`} mono />
        <Fact k={words.os("当前版本")} v={l.version} />
        <Fact k={t("首次发布")} v={fmt.ago(a.first)} />
        <Fact k={words.kiln("工坊")} v={here} />
      </div>
      <div className="fld">
        <span className="cap">{words.kiln("版本")}</span>
        <div className="versions">
          {versions.map((x, i) => (
            <div className="ver" key={x.cid}>
              <b>{x.version}</b>
              <span>{x.notes}</span>
              <span className="when">{i === 0 ? t("{ago} · 当前", { ago: fmt.ago(x.at) }) : fmt.ago(x.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
