import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore, fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ButtonHTMLAttributes, type FormEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { LOCAL_MAX_MB, type LocalChannelState, type LocalEntry, type LocalPeer, type LocalSpot } from "../model.ts";
import "@pol/ui-kit/kiln.css";
import "./local.css";

export type Sent = "sent" | "big" | "failed" | "closed";

export interface NearbyView {
  readonly state: LocalChannelState;
  readonly peers: readonly LocalPeer[];
  readonly busy: Readonly<Record<string, string>>;
  readonly code: string;
  readonly spot: LocalSpot;
  readonly thumbs: Readonly<Record<string, string>>;
}

export interface LocalFace {
  readonly hooks: { readonly history: Source<readonly LocalEntry[]>; readonly nearby: Source<NearbyView> };
  setCode(code: string): void;
  sendFile(endpoint: string, file: File): Promise<Sent>;
  sendText(endpoint: string, text: string): Promise<Sent>;
  save(id: string): Promise<boolean> | boolean;
  copy(text: string): Promise<boolean>;
}

interface LocalUiState {
  writing: LocalPeer | undefined;
  draft: string;
}

export const localUiStore = () =>
  defineStore({
    init: (): LocalUiState => ({ writing: undefined, draft: "" }),
    actions: {
      openWriting(state, peer: LocalPeer) {
        state.writing = peer;
        state.draft = "";
      },
      closeWriting(state) {
        state.writing = undefined;
        state.draft = "";
      },
      setDraft(state, draft: string) {
        state.draft = draft;
      },
    },
  });

interface LocalStoreProps {
  readonly useStore?: SourceHook<LocalUiState>;
  readonly actions?: {
    readonly openWriting: (peer: LocalPeer) => void;
    readonly closeWriting: () => void;
    readonly setDraft: (draft: string) => void;
  };
}

type LocalProps = MainProps<LocalFace, "local"> & LocalStoreProps;
type T = LocalProps["t"];
type UseName = LocalProps["useName"];

const size = (n: number): string =>
  n < 1e6
    ? fmt.number(Math.max(1, Math.round(n / 1e3)), { style: "unit", unit: "kilobyte" })
    : fmt.number(n / 1e6, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

const way = (via: string, t: T): string => (via === "direct" ? t("Direct") : via === "relay" ? t("Via server") : via);

const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
const called = (known: string | undefined, who: string, card: string): string =>
  known !== undefined && known !== short(who) ? known : card || short(who);

type PlainProps = ButtonHTMLAttributes<HTMLButtonElement> & { readonly [data: `data-${string}`]: string };

function Plain(props: PlainProps): ReactNode {
  return <button {...props} />;
}

function To({ code, spot, t }: { readonly code: string; readonly spot: LocalSpot; readonly t: T }): ReactNode {
  const says = !code
    ? t("People on the same network who open Nearby can see you.")
    : spot === "on"
      ? t("People who enter the same code on the same network or nearby can see you. The server only knows which block you’re in.")
      : t("People who enter the same code on the same network can see you.");
  const tag = code && spot === "wait" ? t("Locating…") : code && spot === "none" ? t("Couldn’t get your location.") : "";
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
      {peer.how === "geo" ? <span className="ld-tag">{t("Nearby")}</span> : null}
      {busy !== undefined ? <span className="ld-tag">{busy === "sending" ? t("Sending…") : way(busy, t)}</span> : null}
      <Plain className="btn" data-file={peer.endpoint} onClick={onFile}>
        {t("Files")}
      </Plain>
      <Plain className="btn" data-text={peer.endpoint} onClick={onText}>
        {t("Text")}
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
          {t("Copy")}
        </Plain>
      ) : (
        <Plain className="btn" data-save={entry.id} onClick={onSave}>
          {t("Save")}
        </Plain>
      )}
    </div>
  );
}

function Writing({
  peer,
  text,
  onTextChange,
  useName,
  onClose,
  onSend,
  t,
}: {
  readonly peer: LocalPeer;
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly useName: UseName;
  readonly onClose: () => void;
  readonly onSend: (text: string) => void;
  readonly t: T;
}): ReactNode {
  const name = called(useName(peer.who), peer.who, peer.name);
  const yes = (): void => {
    if (!text.trim()) return;
    const payload = text;
    onClose();
    onSend(payload);
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("Send text to {name}", { name })}
      closeLabel={t("Cancel")}
      closable={false}
      actions={
        <div className="ld-sheet-acts">
          <Button variant="primary" data-yes onClick={yes}>
            {t("Send")}
          </Button>
          <Button variant="ghost" data-close onClick={onClose}>
            {t("Cancel")}
          </Button>
        </div>
      }
    >
      <Textarea rows={6} spellCheck={false} aria-label={t("Text")} value={text} onChange={(e) => onTextChange(e.currentTarget.value)} />
    </Sheet>
  );
}

export function LocalPage({
  useHistory,
  useNearby,
  useMe,
  useApps,
  useName,
  useStore,
  actions,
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
  const title = useApps((apps) => apps.find((a) => a.name === "local")?.title ?? "local");
  const guest = useMe((me) => me.did === undefined);
  const near = useNearby((n) => n);
  const history = useHistory((list) => list);
  const got = useMemo(() => history.filter((e) => e.dir === "in"), [history]);
  const pick = useRef<HTMLInputElement>(null);
  const target = useRef("");
  const [localWriting, setLocalWriting] = useState<LocalPeer | undefined>(undefined);
  const [localDraft, setLocalDraft] = useState("");
  const fallbackStore: SourceHook<LocalUiState> = (select) => select({ writing: localWriting, draft: localDraft });
  const readStore = useStore ?? fallbackStore;
  const writing = readStore((s) => s.writing);
  const draft = readStore((s) => s.draft);
  const openWriting = actions
    ? actions.openWriting
    : (peer: LocalPeer) => {
        setLocalWriting(peer);
        setLocalDraft("");
      };
  const closeWriting = actions
    ? actions.closeWriting
    : () => {
        setLocalWriting(undefined);
        setLocalDraft("");
      };
  const setDraft = actions ? actions.setDraft : setLocalDraft;

  const say = (sent: Sent, name: string): void => {
    if (sent === "big") toast(t("“{name}” is too large. You can send up to {n} MB at a time.", { name, n: LOCAL_MAX_MB }), true);
    else if (sent === "failed") toast(t("Couldn’t send."), true);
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
  const typed = (e: FormEvent<HTMLInputElement>): void => {
    const input = e.currentTarget;
    input.value = input.value.replace(/\D/g, "").slice(0, 4);
    setCode(input.value.length === 4 ? input.value : "");
  };
  const saved = (id: string): void => {
    void Promise.resolve(save(id)).then((ok) => {
      if (!ok) toast(t("This file only lived in the tab that received it and is no longer available."), true);
    });
  };
  const copied = (text: string): void => {
    void copy(text).then((ok) => (ok ? toast(t("Copied")) : toast(t("Couldn’t copy."), true)));
  };

  const people = (): ReactNode => {
    if (guest) {
      return (
        <div className="ld-fork">
          <p className="ld-none">{t("Welcome")}</p>
          <Plain className="btn" data-join="" onClick={() => go("/new")}>
            {t("Sign Up")}
          </Plain>
          <Plain className="btn" data-login="" onClick={() => go("/receive")}>
            {t("Sign In")}
          </Plain>
        </div>
      );
    }
    if (near.state === "none") return <p className="ld-none">{t("The same-network service is off.")}</p>;
    if (near.state === "crowded")
      return <p className="ld-none">{t("Too many people on this network have Nearby open. Try again later.")}</p>;
    if (near.state === "opening") return <p className="ld-none">…</p>;
    if (near.peers.length === 0)
      return <p className="ld-none">{near.code ? t("No one has entered this code yet") : t("No one else on this network yet")}</p>;
    return near.peers.map((peer) => (
      <Person
        key={peer.endpoint}
        peer={peer}
        busy={near.busy[peer.endpoint]}
        useName={useName}
        onFile={() => choose(peer.endpoint)}
        onText={() => openWriting(peer)}
        t={t}
      />
    ));
  };

  const codeInput = (
    <input
      className="field ld-code"
      inputMode="numeric"
      maxLength={4}
      autoComplete="off"
      placeholder={t("Code")}
      aria-label={t("Code")}
      data-code=""
      onInput={typed}
    />
  );
  const barActions = guest ? undefined : codeInput;
  const plain = (
    <PageBar
      title={title}
      picture={null}
      back={{ label: t("Back to Home"), go: () => go("/") }}
      {...(barActions ? { actions: barActions } : {})}
    />
  );
  const bar =
    renderFactorySlot(
      "city.bar",
      { title, picture: { app: { icon: "p-lampas", color: "blue" } }, ...(barActions ? { actions: barActions } : {}) },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame">
      {bar}
      {line}
      <div className="ld">
        <p className="ld-to" data-to="">
          {guest ? null : <To code={near.code} spot={near.spot} t={t} />}
        </p>
        <div data-people="">{people()}</div>
        <div data-got="">
          {!guest && got.length > 0 ? (
            <>
              <h3 className="ld-h">{t("Received")}</h3>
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
          text={draft}
          onTextChange={setDraft}
          useName={useName}
          onClose={closeWriting}
          onSend={(text) => void sendText(writing.endpoint, text).then((sent) => say(sent, ""))}
          t={t}
        />
      ) : null}
    </div>
  );
}
