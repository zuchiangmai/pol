import type { MainProps, Source } from "@pol/ui";
import { type ReactNode, useState } from "react";
import type { Person } from "../model.ts";
import { DoneHead, enter, type Row, Rows, Stages, stageNames, WhoCard } from "./journey.tsx";
import { type Chrome, cityName, IdentityPage } from "./page.tsx";
import { standingWord } from "./receive.tsx";

/** How the person stands in the city (the passport's word): none while it cannot be read. */
export type Standing = "none" | "visitor" | "waiting" | "resident";

/** An unused invitation held on this device for the city being joined. */
export interface HeldCityInvite {
  readonly city: string;
  readonly inviter: string;
}

export interface JoinFace extends Chrome {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly ready: Source<boolean>;
    readonly standing: Source<Standing>;
    readonly heldInvite: Source<HeldCityInvite | null>;
    readonly admitMode: Source<"open" | "manual">;
  };
  /** Signs a join (the passport's 申请加入), with an optional self-introduction; resolves to how the person stands then. */
  readonly ask: (note?: string) => Promise<Standing>;
  /** Claims a held invitation for this city, admitting the person immediately. */
  readonly claimHeld?: () => Promise<Standing>;
  /** The page an invitation is taken on (the passport). */
  readonly invite: string;
  /** Where 进入桌面 leads: the page 新建身份 was opened from, else the desktop. */
  readonly leave: (address?: string) => void;
}

export type JoinProps = MainProps<JoinFace, "pol-identity">;

export function JoinPage(props: JoinProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, t } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={t("Sign Up")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Ask key={move} {...props} /> : null}
    </IdentityPage>
  );
}

function Ask({ ask, claimHeld, invite, go, useCity, useLink, useHeldInvite, useAdmitMode, words, t }: JoinProps): ReactNode {
  const city = useCity((c) => c.did);
  const name = cityName(
    useCity((c) => c.name),
    words,
  );
  const down = useLink((link) => link === "down");
  const heldInvite = useHeldInvite((h) => h);
  const admitMode = useAdmitMode((m) => m);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const send = async (): Promise<void> => {
    setBusy(true);
    setSaid("");
    try {
      if (heldInvite && claimHeld) await claimHeld();
      else await ask(note);
      go("/new/done");
    } catch (err) {
      setSaid(t("Couldn’t send the application: {why}", { why: err instanceof Error ? err.message : String(err) }));
      setBusy(false);
    }
  };
  if (heldInvite) {
    return (
      <div className="jr">
        <Stages at="join" part={0.5} names={stageNames(t)} label={t("Sign-up progress")} />
        <h2 {...enter(0)}>
          {heldInvite.inviter
            ? t("{name} invited you to join this city", { name: heldInvite.inviter })
            : t("Accept Invitation to Join This City")}
        </h2>
        <p {...enter(1, "muted")}>
          {t("Once you accept, you’re a resident of this city right away: you can host events, post in Plaza and add to Archive.")}
        </p>
        <WhoCard mark={city} name={name} line={t("This city")} i={2} />
        <div className="jr-acts">
          <button className="btn primary" type="button" disabled={busy || down} onClick={() => void send()}>
            {busy ? t("Joining…", { $ctx: "accept invite button busy" }) : t("Accept and Join")}
            {down ? ` · ${words["pol-shell"]("needs a connection")}` : null}
          </button>
          <button className="link" type="button" disabled={busy} onClick={() => go("/new/done")}>
            {t("Look Around, Join Later")}
          </button>
        </div>
        <p className="jr-said warn" aria-live="polite">
          {said}
        </p>
      </div>
    );
  }
  if (admitMode === "open") {
    return (
      <div className="jr">
        <Stages at="join" part={0.5} names={stageNames(t)} label={t("Sign-up progress")} />
        <h2 {...enter(0)}>{t("Join This City")}</h2>
        <p {...enter(1, "muted")}>
          {t("Once you join, you’re a resident of this city: you can host events, post in Plaza and add to Archive.")}
        </p>
        <WhoCard mark={city} name={name} line={t("This city")} i={2} />
        <div className="jr-acts">
          <button className="btn primary" type="button" disabled={busy || down} onClick={() => void send()}>
            {busy ? t("Joining…") : t("Join This City")}
            {down ? ` · ${words["pol-shell"]("needs a connection")}` : null}
          </button>
          <button className="link" type="button" disabled={busy} onClick={() => go("/new/done")}>
            {t("Look Around, Join Later")}
          </button>
        </div>
        <p className="jr-said warn" aria-live="polite">
          {said}
        </p>
      </div>
    );
  }
  return (
    <div className="jr">
      <Stages at="join" part={0.5} names={stageNames(t)} label={t("Sign-up progress")} />
      <h2 {...enter(0)}>{t("Apply to Join This City")}</h2>
      <p {...enter(1, "muted")}>
        {t("Once a coordinator approves, you’re a resident of this city: you can host events, post in Plaza and add to Archive.")}
      </p>
      <WhoCard mark={city} name={name} line={t("This city")} i={2} />
      <input
        {...enter(3, "id-field")}
        type="text"
        maxLength={160}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t("Introduce yourself briefly (optional, for coordinators to check)")}
        aria-label={t("Introduction")}
      />
      <p {...enter(4, "jr-aside")}>
        {t("Have an invite code?")}
        <button className="link" type="button" onClick={() => go(invite)}>
          {t("Join with an Invite Code")}
        </button>
      </p>
      <div className="jr-acts">
        <button className="btn primary" type="button" disabled={busy || down} onClick={() => void send()}>
          {busy ? t("Sending…") : t("Send Application")}
          {down ? ` · ${words["pol-shell"]("needs a connection")}` : null}
        </button>
        <button className="link" type="button" disabled={busy} onClick={() => go("/new/done")}>
          {t("Look Around, Apply Later")}
        </button>
      </div>
      <p className="jr-said warn" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

/** 欢迎: what 新建身份 came to. */
export function DonePage(props: JoinProps): ReactNode {
  const { usePerson, useStanding, useCity, leave, usePanelInfo, renderFactorySlot, back, t } = props;
  const person = usePerson((p) => p);
  const standing = useStanding((s) => s);
  const city = useCity((c) => c.did);
  const here = useCity((c) => standingWord(c, t));
  const resident = useCity((c) => c.resident);
  if (!person) {
    return (
      <IdentityPage
        title={t("Sign Up")}
        renderFactorySlot={renderFactorySlot}
        usePanelInfo={usePanelInfo}
        back={back}
        onStepBack={() => leave()}
      >
        {null}
      </IdentityPage>
    );
  }
  const name = person.nickname || person.name || person.handle || "";
  const subLine =
    person.nickname && person.name ? `@${person.name}` : (person.handle ?? `${person.did.slice(0, 12)}…${person.did.slice(-6)}`);
  const rows: Row[] = [
    person.recovery === "unsaved"
      ? { id: "key", label: t("Recovery Key"), state: "wait", text: t("Not saved yet") }
      : { id: "key", label: t("Recovery Key"), state: "done", text: t("Confirmed") },
    resident
      ? { id: "city", label: t("This city"), state: "done", text: here }
      : standing === "waiting"
        ? { id: "city", label: t("This city"), state: "wait", text: t("Waiting for a coordinator to admit you") }
        : { id: "city", label: t("This city"), state: "wait", text: t("Not joined yet") },
  ];
  return (
    <IdentityPage
      title={t("Sign Up")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={() => leave()}
    >
      <div className="jr">
        <DoneHead city={city} title={name ? t("Welcome, {name}", { name }) : t("Welcome")} />
        <WhoCard mark={person.did} name={name || t("You")} line={subLine} i={2} />
        <Rows rows={rows} label={t("Sign-up progress")} i={3} />
        <p className="muted">
          {resident
            ? ""
            : standing === "waiting"
              ? t("Once a coordinator approves, you’re a resident of this city.")
              : t("You can apply to join this city from Passport at any time.")}
        </p>
        <div className="jr-acts">
          <button className="btn primary" type="button" onClick={() => leave()}>
            {t("Go to Home")}
          </button>
          <button className="link" type="button" onClick={() => leave("/card")}>
            {t("Set up profile card")}
          </button>
        </div>
      </div>
    </IdentityPage>
  );
}
