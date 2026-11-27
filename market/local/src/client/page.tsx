/* 在地传输的整页：在一处开着这一页的人互相看得见，点一个人就把文件、一段字递过去，不用扫码。
   上面是标题和四位口令，一行说谁看得到你；中间是附近的人（每人「文件」「文字」两个键）；下面是已接收。
   没有身份时是「欢迎」和新建身份、登录已有账号两个键，都去身份页。
   pol: the page only draws. The channel, the device's place, reading and saving files and copying are the interface
   plugin's (nearby.ts), given as the source `useNearby` and actions; what this device kept is the model's source
   `useHistory`. The sheet to write a text is the parts library's Sheet. Each screen keeps the HTML V0.2's page drew
   (test/screens/), so its buttons have no type, as there, and its way back draws V0.2's chevron. */

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ButtonHTMLAttributes, type FormEvent, type ReactNode, useMemo, useRef, useState } from "react";
import type { LocalEntry, LocalPeer } from "../model.ts";
import "@pol/ui-kit/kiln.css";
import "./local.css";
import { MAX_MB, type Nearby, type Sent, type Spot } from "./nearby.ts";

/** What 在地传输's registration hands its page (index.ts). */
export interface LocalFace {
  readonly hooks: { readonly history: Source<readonly LocalEntry[]>; readonly nearby: Source<Nearby> };
  setCode(code: string): void;
  sendFile(endpoint: string, file: File): Promise<Sent>;
  sendText(endpoint: string, text: string): Promise<Sent>;
  save(id: string): boolean;
  copy(text: string): Promise<boolean>;
}

export type LocalProps = MainProps<LocalFace, "local">;
type T = LocalProps["t"];
type UseName = LocalProps["useName"];

/* 一次最多递这么大，按 KB、MB 说 */
const size = (n: number): string =>
  n < 1e6
    ? fmt.number(Math.max(1, Math.round(n / 1e3)), { style: "unit", unit: "kilobyte" })
    : fmt.number(n / 1e6, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

/* 走的哪条路 */
const way = (via: string, t: T): string => (via === "direct" ? t("直连") : via === "relay" ? t("中转") : via);

/** How useName says someone it has no name for: the end of their DID (packages/device names.ts shortName). */
const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
/** V0.2's os.name: the city's name for a person (`known`, what useName said), else the name on their card, else the end of their DID. */
const called = (known: string | undefined, who: string, card: string): string =>
  known !== undefined && known !== short(who) ? known : card || short(who);

type PlainProps = ButtonHTMLAttributes<HTMLButtonElement> & { readonly [data: `data-${string}`]: string };

/** A button as V0.2's page drew it, with no type: none of them is in a form. */
function Plain(props: PlainProps): ReactNode {
  return <button {...props} />;
}

/** The way back to the desktop, with V0.2's chevron as its frame drew it. */
function Home({ t }: { readonly t: T }): ReactNode {
  return (
    <button type="button" className="home" data-home="" aria-label={t("返回桌面")}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 6l-6 6 6 6" />
      </svg>
    </button>
  );
}

/* 去向一行：谁看得到你；有位置时加上服务器拿到的是什么。定位在找、拿不到是一个小标记 */
function To({ code, spot, t }: { readonly code: string; readonly spot: Spot; readonly t: T }): ReactNode {
  const says = !code
    ? t("同一网络中打开本应用的人可以看到你")
    : spot === "on"
      ? t("输入相同口令且在同一网络或附近的人可以看到你；服务器仅获知你所在的街区")
      : t("输入相同口令且在同一网络的人可以看到你");
  const tag = code && spot === "wait" ? t("正在定位") : code && spot === "none" ? t("无法获取位置") : "";
  return (
    <>
      {says}
      {tag ? (
        <>
          {" "}
          <span className="ld-tag">{tag}</span>
        </>
      ) : null}
    </>
  );
}

function Person({
  peer,
  busy,
  useName,
  onFile,
  onText,
  t,
}: {
  readonly peer: LocalPeer;
  readonly busy: string | undefined;
  readonly useName: UseName;
  readonly onFile: () => void;
  readonly onText: () => void;
  readonly t: T;
}): ReactNode {
  const name = called(useName(peer.who), peer.who, peer.name);
  return (
    <div className="ld-row">
      <Sigil value={peer.who} size={40} />
      <strong className="grow">{name}</strong>
      {peer.how === "geo" ? <span className="ld-tag">{t("附近")}</span> : null}
      {busy !== undefined ? <span className="ld-tag">{busy === "sending" ? t("正在发送") : way(busy, t)}</span> : null}
      <Plain className="btn" data-file={peer.endpoint} onClick={onFile}>
        {t("文件")}
      </Plain>
      <Plain className="btn" data-text={peer.endpoint} onClick={onText}>
        {t("文字")}
      </Plain>
    </div>
  );
}

function Received({
  entry,
  thumb,
  useName,
  onSave,
  onCopy,
  t,
}: {
  readonly entry: LocalEntry;
  readonly thumb: string | undefined;
  readonly useName: UseName;
  readonly onSave: () => void;
  readonly onCopy: () => void;
  readonly t: T;
}): ReactNode {
  const name = called(useName(entry.who), entry.who, entry.name);
  const text = entry.kind === "text";
  return (
    <div className="ld-row ld-got">
      {thumb ? <img className="ld-thumb" src={thumb} alt="" /> : <Sigil value={entry.who} size={40} />}
      <span className="grow">
        <strong>{name}</strong>
        {text ? (
          <span className="ld-text">{entry.text}</span>
        ) : (
          <span>
            {entry.file} · {size(entry.size)}
          </span>
        )}
      </span>
      <span className="ld-tag">{way(entry.via, t)}</span>
      {text ? (
        <Plain className="btn" data-copy={entry.id} onClick={onCopy}>
          {t("复制")}
        </Plain>
      ) : (
        <Plain className="btn" data-save={entry.id} onClick={onSave}>
          {t("保存")}
        </Plain>
      )}
    </div>
  );
}

/** The sheet to write a text to `peer`; it sends on 发送 when something is written. */
function Writing({
  peer,
  useName,
  onClose,
  onSend,
  t,
}: {
  readonly peer: LocalPeer;
  readonly useName: UseName;
  readonly onClose: () => void;
  readonly onSend: (text: string) => void;
  readonly t: T;
}): ReactNode {
  const [text, setText] = useState("");
  const name = called(useName(peer.who), peer.who, peer.name);
  const yes = (): void => {
    if (!text.trim()) return;
    onClose();
    onSend(text);
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("向 {name} 发送文字", { name })}
      closeLabel={t("取消")}
      closable={false}
      actions={
        <div className="ld-sheet-acts">
          <Button variant="primary" data-yes onClick={yes}>
            {t("发送")}
          </Button>
          <Button variant="ghost" data-close onClick={onClose}>
            {t("取消")}
          </Button>
        </div>
      }
    >
      <Textarea rows={6} spellCheck={false} aria-label={t("文字")} value={text} onChange={(e) => setText(e.currentTarget.value)} />
    </Sheet>
  );
}

export function LocalPage({
  useHistory,
  useNearby,
  useMe,
  useApps,
  useName,
  renderFactorySlot,
  go,
  toast,
  setCode,
  sendFile,
  sendText,
  save,
  copy,
  t,
}: LocalProps): ReactNode {
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "local")?.title ?? "local");
  // 名片上要有名字：游客（还没有身份）先选新来的还是我有账号
  const guest = useMe((me) => me.did === undefined);
  const near = useNearby((n) => n);
  const history = useHistory((list) => list);
  const got = useMemo(() => history.filter((e) => e.dir === "in"), [history]);
  const pick = useRef<HTMLInputElement>(null);
  const target = useRef("");
  const [writing, setWriting] = useState<LocalPeer | undefined>(undefined);

  const say = (sent: Sent, name: string): void => {
    if (sent === "big") toast(t("「{name}」过大，单次最多 {n} MB", { name, n: MAX_MB }), true);
    else if (sent === "failed") toast(t("发送失败"), true);
  };
  const files = async (endpoint: string, chosen: readonly File[]): Promise<void> => {
    for (const file of chosen) say(await sendFile(endpoint, file), file.name);
  };
  const choose = (endpoint: string): void => {
    const input = pick.current;
    if (!input) return;
    target.current = endpoint;
    input.value = "";
    input.click();
  };
  /* 输满四位就换到这个口令、开始定位（这一下是用户自己按的，浏览器才肯问定位）；删掉一位就回到只看同一个网络 */
  const typed = (e: FormEvent<HTMLInputElement>): void => {
    const input = e.currentTarget;
    input.value = input.value.replace(/\D/g, "").slice(0, 4);
    setCode(input.value.length === 4 ? input.value : "");
  };
  const saved = (id: string): void => {
    // A file received when the page was open before: its bytes went with that page.
    if (!save(id)) toast(t("文件只在收到它的那一页里，已经不在了"), true);
  };
  const copied = (text: string): void => {
    void copy(text).then((ok) => (ok ? toast(t("已复制")) : toast(t("复制失败"), true)));
  };

  const people = (): ReactNode => {
    if (guest) {
      return (
        <div className="ld-fork">
          <p className="ld-none">{t("欢迎")}</p>
          <Plain className="btn" data-join="" onClick={() => go("/new")}>
            {t("注册")}
          </Plain>
          <Plain className="btn" data-login="" onClick={() => go("/receive")}>
            {t("登录")}
          </Plain>
        </div>
      );
    }
    if (near.state === "none") return <p className="ld-none">{t("同网服务未开启")}</p>;
    if (near.state === "crowded") return <p className="ld-none">{t("这个网络上打开在地传输的人太多了，请稍后再试")}</p>;
    if (near.state === "opening") return <p className="ld-none">…</p>;
    if (near.peers.length === 0) return <p className="ld-none">{near.code ? t("暂无人输入此口令") : t("同一网络中暂无他人")}</p>;
    return near.peers.map((peer) => (
      <Person
        key={peer.endpoint}
        peer={peer}
        busy={near.busy[peer.endpoint]}
        useName={useName}
        onFile={() => choose(peer.endpoint)}
        onText={() => setWriting(peer)}
        t={t}
      />
    ));
  };

  return (
    <div className="frame">
      <div className="ld">
        <header className="ld-top">
          {(() => {
            const switcher = renderFactorySlot("city.switcher", { title, picture: { app: { icon: "p-lampas", color: "blue" } } });
            return switcher ? (
              <>
                {switcher}
                <span className="grow" />
              </>
            ) : (
              <>
                <Home t={t} />
                <h1 className="grow">{title}</h1>
              </>
            );
          })()}
          <input
            className="field ld-code"
            inputMode="numeric"
            maxLength={4}
            autoComplete="off"
            placeholder={t("口令")}
            aria-label={t("口令")}
            data-code=""
            onInput={typed}
          />
        </header>
        <p className="ld-to" data-to="">
          {guest ? null : <To code={near.code} spot={near.spot} t={t} />}
        </p>
        <div data-people="">{people()}</div>
        <div data-got="">
          {!guest && got.length > 0 ? (
            <>
              <h3 className="ld-h">{t("已接收")}</h3>
              {got.map((entry) => (
                <Received
                  key={entry.id}
                  entry={entry}
                  thumb={near.thumbs[entry.id]}
                  useName={useName}
                  onSave={() => saved(entry.id)}
                  onCopy={() => copied(entry.text)}
                  t={t}
                />
              ))}
            </>
          ) : null}
        </div>
        <input
          type="file"
          multiple
          hidden
          data-pick=""
          ref={pick}
          onChange={(e) => {
            const chosen = e.currentTarget.files;
            if (target.current && chosen?.length) void files(target.current, [...chosen]);
          }}
        />
      </div>
      {writing ? (
        <Writing
          key={writing.endpoint}
          peer={writing}
          useName={useName}
          onClose={() => setWriting(undefined)}
          onSend={(text) => void sendText(writing.endpoint, text).then((sent) => say(sent, ""))}
          t={t}
        />
      ) : null}
    </div>
  );
}
