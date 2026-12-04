import type { EntryProps, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type FormEvent, type ReactNode, useRef } from "react";
import type { CitySheetFace, CitySheetUi, CityStanding, CityWords, FoundCity, OtherCity } from "../model.ts";

interface SheetStoreProps {
  readonly useStore: SourceHook<CitySheetUi>;
  readonly actions: {
    readonly type: (text: string) => void;
    readonly note?: (text: string) => void;
  };
}

export type CitySheetProps = EntryProps<"shell.overlay", CitySheetFace, never, "pol-shell"> & SheetStoreProps;

const standingWord = (standing: CityStanding | undefined, words: CityWords): string | undefined =>
  standing === undefined
    ? undefined
    : {
        coordinator: words.os("Coordinator"),
        curator: words.os("Curator"),
        resident: words.os("Resident"),
        waiting: words.os("Awaiting admission"),
        visitor: words.os("Visiting"),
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
      title={words.os("Cities")}
      closeLabel={words.kernel("OK")}
      closable={false}
      className="city-sheet"
      {...(asks && joinFailed !== undefined ? { error: joinFailed } : {})}
      actions={
        <>
          {asks ? (
            <button type="button" className="city-sheet-ok" disabled={joining || down} onClick={askToJoin}>
              {words.os("Apply to Join")}
              {down ? ` · ${t("needs a connection")}` : null}
            </button>
          ) : canSignIn ? (
            <button type="button" className="city-sheet-ok" onClick={signIn}>
              {t("Sign In or Sign Up")}
            </button>
          ) : null}
          <button type="button" className={hasPrimary ? "city-sheet-ok plain" : "city-sheet-ok"} onClick={close}>
            {words.kernel("OK")}
          </button>
        </>
      }
    >
      {note === undefined ? null : held ? (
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
          placeholder={t("Introduction (optional, for coordinators)")}
          aria-label={t("Introduction (optional, for coordinators)")}
          onChange={(event) => actions.note?.(event.target.value)}
        />
      ) : null}
      {waiting ? (
        <p className="city-sheet-note">{words["pol-passport"]("Application sent. Waiting for a coordinator to admit you.")}</p>
      ) : null}
    </Sheet>
  );
}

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
            <span className="city-pick-name">{here.name || t("This city")}</span>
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
          placeholder={t("City name or address")}
          aria-label={t("City name or address")}
          onChange={(event) => {
            actions.type(event.target.value);
            look(event.target.value);
          }}
        />
        <button className="city-add-go" type="submit" disabled={going}>
          {t("Go")}
        </button>
      </form>
      <p className="city-add-wrong" hidden={wrong === undefined}>
        {wrong === "name" ? words.passport("Couldn’t find this city.") : t("There’s no city at this address.")}
      </p>
      <ul className="city-list city-found" hidden={!found?.length}>
        {(found ?? []).map((one) => (
          <Found key={one.did} one={one} current={one.did === here.did} pick={pick} />
        ))}
      </ul>
    </div>
  );
}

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
  if (other.closed !== undefined) {
    return (
      <li>
        <button className="city-pick city-closed" type="button" onClick={() => go(other.did)}>
          <Sigil value={other.did} size={32} />
          <span className="city-pick-name">
            <span>{other.name}</span>
            <span className="city-pick-when">{t("Closed on {date}", { date: fmt.date(other.closed) })}</span>
          </span>
          <span className="city-role city-role-closed">{t("Closed")}</span>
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
      aria-label={words.os("Remove {name} from the List", { name: other.name })}
      onClick={() => forget(other.did)}
    >
      ×
    </button>
  );
}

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
