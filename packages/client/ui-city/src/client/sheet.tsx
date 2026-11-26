// The city's sheet, over every page (shell.overlay), as the parts library's
// Sheet: the cities to switch to, this one first with how the person stands
// in it (its name only: what the city says it is belongs to 大使馆 and the
// search engines, not to this list), then the others this device keeps (a dot
// where something is new; one the person only visited can be removed);
// another city found by its name (the city index answers as it is typed) or
// by its site's address; and, for a visitor, asking to join, after which the
// sheet says the join waits for a coordinator. How the way to the city
// stands is said only when it is not as it should be.
//
// What is typed in the field is kept in the registration's store (dsh's
// store seat), so the sheet closed and opened again finds it; what the index
// found, and what went wrong, are the model's (state.ts). Asking to join
// needs the city's answer: with no way to the city the button says so and
// cannot be pressed (useLink). While the directory lacks the person's identity
// and only they can put it back, the note that says so, and 申请加入, ask them
// for the recovery key (the model's need).

import type { EntryProps, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type FormEvent, type ReactNode, useRef } from "react";
import type { CitySheetFace, CitySheetUi, CityStanding, CityWords, FoundCity, OtherCity } from "../model.ts";

/** What the sheet's store hands it: the words typed, and the one way to change them. */
export interface SheetStoreProps {
  readonly useStore: SourceHook<CitySheetUi>;
  readonly actions: {
    readonly type: (text: string) => void;
    readonly note?: (text: string) => void;
  };
}

export type CitySheetProps = EntryProps<"shell.overlay", CitySheetFace, never, "pol-shell"> & SheetStoreProps;

/** How the person stands in a city, in the words V0.2's switcher said it. */
const standingWord = (standing: CityStanding | undefined, words: CityWords): string | undefined =>
  standing === undefined
    ? undefined
    : {
        coordinator: words.os("协调者"),
        curator: words.os("策展人"),
        resident: words.os("居民"),
        waiting: words.os("待准入"),
        visitor: words.os("参观"),
      }[standing];

export function CitySheetView(props: CitySheetProps): ReactNode {
  const { useSheet, useStore, actions, useLink, close, join, signIn, need, words, t } = props;
  const open = useSheet((s) => s.open);
  const waiting = useSheet((s) => s.waiting);
  const visiting = useSheet((s) => s.visiting);
  const signedOut = useSheet((s) => s.signedOut === true);
  const manualJoin = useSheet((s) => s.manualJoin === true);
  const joining = useSheet((s) => s.joining);
  const joinFailed = useSheet((s) => s.joinFailed);
  const note = useSheet((s) => s.note);
  const held = useSheet((s) => s.held);
  const joinNote = useStore((s) => s.joinNote ?? "");
  const down = useLink((link) => link === "down");
  // A visitor's one main action here is asking to join, and one press signs it; then 确定 is the plain one.
  const asks = visiting && !waiting;
  const canSignIn = signedOut && signIn !== undefined;
  const hasPrimary = asks || canSignIn;
  const askToJoin = (): void => {
    if (held) {
      need();
      return;
    }
    void join(joinNote).then(() => actions.note?.(""));
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(now) => {
        if (!now) close();
      }}
      title={words.os("城")}
      closeLabel={words.kernel("确定")}
      closable={false}
      className="city-sheet"
      {...(asks && joinFailed !== undefined ? { error: joinFailed } : {})}
      actions={
        <>
          {asks ? (
            // While only the person can register their identity again, the press asks them for the key.
            <button type="button" className="city-sheet-ok" disabled={joining || down} onClick={askToJoin}>
              {words.os("申请加入")}
              {down ? ` · ${t("要联网")}` : null}
            </button>
          ) : canSignIn ? (
            <button type="button" className="city-sheet-ok" onClick={signIn}>
              {t("登录 / 注册")}
            </button>
          ) : null}
          <button type="button" className={hasPrimary ? "city-sheet-ok plain" : "city-sheet-ok"} onClick={close}>
            {words.kernel("确定")}
          </button>
        </>
      }
    >
      {note === undefined ? null : held ? (
        // 身份未注册: a press asks the person for the recovery key.
        <button type="button" className="city-sheet-note held" onClick={need}>
          {note}
        </button>
      ) : (
        <p className="city-sheet-note">{note}</p>
      )}
      <Cities {...props} />
      {asks && manualJoin ? (
        <input
          className="city-join-note"
          type="text"
          maxLength={280}
          value={joinNote}
          placeholder={t("自我介绍（选填，供协调者参考）")}
          aria-label={t("自我介绍（选填，供协调者参考）")}
          onChange={(event) => actions.note?.(event.target.value)}
        />
      ) : null}
      {waiting ? <p className="city-sheet-note">{words["pol-passport"]("申请已发送，等待协调者准入")}</p> : null}
    </Sheet>
  );
}

/** The cities: this one, the others kept here, the field that finds another, and what it found. */
function Cities({ useSheet, useStore, actions, close, go, forget, look, goTo, pick, words, t }: CitySheetProps): ReactNode {
  const here = useSheet((s) => s.here);
  const standing = useSheet((s) => s.standing);
  const others = useSheet((s) => s.others);
  const found = useSheet((s) => s.found);
  const wrong = useSheet((s) => s.wrong);
  const going = useSheet((s) => s.going);
  const typed = useStore((s) => s.typed);
  const role = standingWord(standing, words);
  const fieldRef = useRef<HTMLInputElement>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (typed.trim() === "") {
      fieldRef.current?.focus();
      return;
    }
    void goTo(typed);
  };
  return (
    <div className="city-sheet-cities">
      <ul className="city-list">
        <li>
          <button className="city-pick on" type="button" aria-current="true" onClick={close}>
            <Sigil value={here.did} size={32} />
            <span className="city-pick-name">{here.name || t("本城")}</span>
            {role === undefined ? null : <span className="city-role">{role}</span>}
            <span className="city-check">✓</span>
          </button>
        </li>
        {others.map((other) => (
          <Other key={other.did} other={other} go={go} forget={forget} words={words} t={t} />
        ))}
      </ul>
      <form className="city-add" onSubmit={submit}>
        <input
          ref={fieldRef}
          type="search"
          enterKeyHint="go"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          placeholder={t("城的名字或网址")}
          aria-label={t("城的名字或网址")}
          onChange={(event) => {
            actions.type(event.target.value);
            look(event.target.value);
          }}
        />
        <button className="city-add-go" type="submit" disabled={going}>
          {t("前往")}
        </button>
      </form>
      <p className="city-add-wrong" hidden={wrong === undefined}>
        {wrong === "name" ? words.passport("未找到此城") : t("这个网址不是一座城")}
      </p>
      <ul className="city-list city-found" hidden={!found?.length}>
        {(found ?? []).map((one) => (
          <Found key={one.did} one={one} current={one.did === here.did} pick={pick} />
        ))}
      </ul>
    </div>
  );
}

/**
 * Another city kept here: how the person stands there, a dot where something is new. Only a city the person merely
 * visited leaves the list with ×; one they live in or wait for stays until they leave it.
 */
function Other({
  other,
  go,
  forget,
  words,
  t,
}: {
  readonly other: OtherCity;
  readonly go: (did: string) => void;
  readonly forget: (did: string) => void;
  readonly words: CityWords;
  readonly t: CitySheetProps["t"];
}): ReactNode {
  const role = standingWord(other.standing, words);
  // A closed city (zumind 0184): its mark grey, the day it closed under its name, and 已关闭 where the standing is said.
  if (other.closed !== undefined) {
    return (
      <li>
        <button className="city-pick city-closed" type="button" onClick={() => go(other.did)}>
          <Sigil value={other.did} size={32} />
          <span className="city-pick-name">
            <span>{other.name}</span>
            <span className="city-pick-when">{t("{date}关闭", { date: fmt.date(other.closed) })}</span>
          </span>
          <span className="city-role city-role-closed">{t("已关闭")}</span>
        </button>
        {other.member ? null : <Forget other={other} forget={forget} words={words} />}
      </li>
    );
  }
  return (
    <li>
      <button className="city-pick" type="button" onClick={() => go(other.did)}>
        <Sigil value={other.did} size={32} />
        <span className="city-pick-name">
          {other.name}
          {other.fresh ? <i className="city-fresh" /> : null}
        </span>
        {role === undefined ? null : <span className="city-role">{role}</span>}
      </button>
      {other.member ? null : <Forget other={other} forget={forget} words={words} />}
    </li>
  );
}

/** The × that takes a city off this device's list (its records stay). */
function Forget({
  other,
  forget,
  words,
}: {
  readonly other: OtherCity;
  readonly forget: (did: string) => void;
  readonly words: CityWords;
}): ReactNode {
  return (
    <button
      className="city-drop"
      type="button"
      aria-label={words.os("从列表中移除 {name}", { name: other.name })}
      onClick={() => forget(other.did)}
    >
      ×
    </button>
  );
}

/** A city the index found, as a row like the kept cities'; this city is marked as the current one. */
function Found({
  one,
  current,
  pick,
}: {
  readonly one: FoundCity;
  readonly current: boolean;
  readonly pick: (one: FoundCity) => void;
}): ReactNode {
  const parts = (
    <>
      <Sigil value={one.did} size={32} />
      <span className="city-pick-name">{one.name}</span>
      <span className="city-site">{new URL(one.origin).host}</span>
    </>
  );
  return (
    <li>
      {current ? (
        <div className="city-pick on" aria-current="true">
          {parts}
          <span className="city-check">✓</span>
        </div>
      ) : (
        <button className="city-pick" type="button" onClick={() => pick(one)}>
          {parts}
        </button>
      )}
    </li>
  );
}
