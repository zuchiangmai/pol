import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Check, Footprints, Ruler } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { BoneTicket, Placeholder } from "../../bones.tsx";
import type { Deps } from "../../deps.ts";
import { Confirm, TopBar, Waiting } from "../../parts.tsx";
import { birthLabel, ethnicityLabel, sexLabel } from "../../personal.tsx";
import { isComplete, type Profile as Saved } from "../../profile.ts";
import { holdScreen } from "../live.ts";
import { DEVICES, deviceTitle } from "../registry.tsx";
import { BirthFields, birthFrom, birthParts, Choice, failText, NO_BIRTH, NotSaved, SexField, useOnce } from "../station-parts.tsx";
import { useStampBook } from "../visit/book.ts";
import { useChime } from "../visit/chime.ts";
import { Finish } from "../visit/finish.tsx";
import { useLeave } from "../visit/leave.tsx";
import { CLOCKS_MS } from "../visit/outcome.ts";
import { PhoneDown } from "../visit/phone-down.tsx";
import { Need, Prepare } from "../visit/ticket.tsx";
import { ETHNICITIES, type Ethnicity, POLL_MS, type Profile, WAIT_MS } from "./seca-self-flow.ts";

const t = domain("health");

function SecaDown({ children }: { children: ReactNode }) {
  const tick = { name: t("Check mark"), icon: <Check aria-hidden="true" />, bare: true };
  return (
    <PhoneDown
      steps={[
        {
          text: t("Tap Start Test and step on. When your weight shows, enter your waist in the lower cm field"),
          keys: [{ name: "Start Test" }, { name: "cm", icon: <Ruler aria-hidden="true" /> }],
        },
        { text: t("When “BIA” shows, about 10 to 20 seconds later, tap the check mark"), keys: [tick] },
        { text: t("When “Authorized personnel only” shows, tap the check mark"), keys: [tick] },
        { text: t("On “Date of birth”, enter yours and tap the check mark"), keys: [tick] },
      ]}
    >
      {children}
    </PhoneDown>
  );
}

function Facts({ p, edit }: { p: Saved; edit: () => void }) {
  const parts = [p.birth ? birthLabel(p.birth) : null, sexLabel(p.gender), p.ethnicity ? ethnicityLabel(p.ethnicity) : null].filter(
    (x): x is string => !!x,
  );
  if (!parts.length) return null;
  return (
    <div className="h-seca-facts">
      <p className="h-note">{parts.join(" · ")}</p>
      <Button variant="secondary" onClick={edit}>
        {t("Edit details")}
      </Button>
    </div>
  );
}

type State =
  | { s: "loading" }
  | { s: "form"; err?: string; edit?: boolean }
  | { s: "registering" }
  | { s: "ready"; note?: "timeout" | "replaced" | "failed" | "error"; err?: string; since?: number }
  | { s: "confirm"; queue: number }
  | { s: "waiting"; since: number; unsaved?: boolean }
  | { s: "finished"; at: number; device: string };

export function SecaSelf({ deps, device, back, changed }: { deps: Deps; device: string; back: () => void; changed: () => void }) {
  const [kept, setSt] = useState<State>({ s: "loading" });
  const { scans } = useStampBook().results;
  const since = kept.s === "ready" ? kept.since : undefined;
  const taken = since === undefined ? undefined : scans?.find((x) => x.start_ms >= since - CLOCKS_MS);
  const st: State = taken ? { s: "finished", at: taken.start_ms, device: taken.device } : kept;
  const [born, setBorn] = useState(NO_BIRTH);
  const [gender, setGender] = useState<Profile["gender"] | null>(null);
  const [eth, setEth] = useState<Ethnicity | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const [saved, setSaved] = useState<Saved>({});
  const [now, setNow] = useState(deps.now());
  const alive = useRef(true);
  const register = useCallback(
    async (p: Profile) => {
      setSt({ s: "registering" });
      const r = await deps.seca.register(p).catch(() => ({ ok: false as const, code: "failed" }));
      if (!alive.current) return;
      if (r.ok) return setSt({ s: "ready" });
      setKnown({ birth: false, gender: false });
      setSt({ s: "form", err: r.code });
    },
    [deps],
  );

  useEffect(() => {
    alive.current = true;
    let live = true;
    void (async () => {
      const p = await deps.profile.get().catch((): Saved => ({}));
      if (!live) return;
      setSaved(p);
      const since = await deps.seca.pending().catch(() => null);
      const registered = since === null && !!(await deps.seca.idp());
      if (!live) return;
      if (since !== null) return setSt({ s: "waiting", since });
      if (registered) return setSt({ s: "ready" });
      setBorn(birthParts(p.birth));
      if (p.gender) setGender(p.gender);
      if (p.ethnicity) setEth(p.ethnicity);
      setKnown({ birth: !!p.birth, gender: !!p.gender });
      if (isComplete(p)) return void register(p);
      setSt({ s: "form" });
    })().catch(() => live && setSt({ s: "form", err: "failed" }));
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, register]);

  const waiting = st.s === "waiting" ? st.since : null;
  useEffect(() => {
    if (waiting === null) return;
    let stop = false;
    let got = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const once = async () => {
      if (running) return;
      running = true;
      const r = await deps.seca.poll().catch((): { state: "error" } => ({ state: "error" }));
      running = false;
      if (stop) return;
      setNow(deps.now());
      if (r.state === "ready") {
        changed();
        return setSt({ s: "finished", at: r.at, device: r.device });
      }
      if (r.state === "unsaved") {
        got = true;
        setSt({ s: "waiting", since: waiting, unsaved: true });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      if (r.state === "waiting" || r.state === "error") {
        if (!got && deps.now() - waiting > WAIT_MS) return setSt({ s: "ready", note: r.state === "error" ? "error" : "timeout" });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      if (r.state === "none") changed();
      if (r.state === "none") return setSt({ s: "ready", since: waiting });
      setSt(r.state === "cancelled" ? { s: "ready" } : { s: "ready", note: r.state });
    };
    void once();
    const off = deps.onVisible(() => {
      clearTimeout(timer);
      void once();
    });
    return () => {
      stop = true;
      clearTimeout(timer);
      off();
    };
  }, [waiting, deps, changed]);

  const save = useCallback(async () => {
    const birth = birthFrom(born, deps.now());
    if ((!known.birth && !birth) || (!known.gender && !gender) || !eth) return;
    try {
      await deps.profile.set({
        ethnicity: eth,
        ...(known.birth || !birth ? {} : { birth }),
        ...(known.gender || !gender ? {} : { gender }),
      });
    } catch {
      return setSt((cur) => ({ s: "form", err: "save", edit: cur.s === "form" && !!cur.edit }));
    }
    const cur = await deps.profile.get();
    setSaved(cur);
    if (await deps.seca.idp()) return void (alive.current && setSt({ s: "ready" }));
    if (isComplete(cur)) await register(cur);
  }, [deps, born, gender, eth, register, known]);

  const edit = useCallback(() => {
    setBorn(birthParts(saved.birth));
    if (saved.gender) setGender(saved.gender);
    if (saved.ethnicity) setEth(saved.ethnicity);
    setKnown({ birth: false, gender: false });
    setSt({ s: "form", edit: true });
  }, [saved]);

  const [pending, once] = useOnce();
  const waits = st.s === "waiting";
  const testing = pending || waits;
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);
  useEffect(() => (waits ? holdScreen() : undefined), [waits]);
  const chime = useChime();
  const [asked, setAsked] = useState(false);
  const go = useCallback(async () => {
    const r = await deps.seca.start(device);
    if (!alive.current) return;
    if (!r.ok) return setSt(r.code === "noprofile" ? { s: "form" } : { s: "ready", err: r.code });
    setSt({ s: "waiting", since: deps.now() });
  }, [deps, device]);

  const begin = useCallback(async () => {
    chime();
    const w = await deps.seca.shouldWarn();
    if (!alive.current) return;
    if (w.warn) setSt({ s: "confirm", queue: w.queue });
    else await go();
  }, [deps, go, chime]);

  const leave = useLeave(waits, back);
  const cancel = useCallback(async () => {
    setAsked(false);
    setSt({ s: "ready" });
    await deps.seca.cancel();
  }, [deps]);

  const ready = (known.birth || birthFrom(born, deps.now()) !== null) && (known.gender || gender !== null) && eth !== null;
  const mins = st.s === "waiting" ? Math.max(0, Math.floor((now - st.since) / 60_000)) : 0;

  return (
    <div className="h-page h-self">
      <TopBar title={deviceTitle("seca")} sub={DEVICES.seca.model} back="page" onBack={leave.back} />
      {st.s === "finished" ? <Finish deps={deps} test={{ kind: "seca", device: st.device, at: st.at }} /> : null}
      {st.s === "loading" ? (
        <Placeholder title={t("Opening…")}>
          <BoneTicket />
        </Placeholder>
      ) : null}
      {st.s === "registering" ? (
        <Waiting
          title={t("Registering, please wait…")}
          note={t("The first time, your details are registered on the device. This usually takes 10 to 20 seconds.")}
        />
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("Before You Measure")}</h2>
          <p className="h-note">{t("Used to calculate body composition. You only need to fill this in once.")}</p>
          {known.birth ? null : <BirthFields value={born} onChange={setBorn} now={deps.now()} />}
          {known.gender ? null : <SexField value={gender} onChange={setGender} />}
          <Choice label={t("Ethnicity")} options={ETHNICITIES} value={eth} onChange={setEth} text={ethnicityLabel} />
          {st.err ? (
            <p className="h-notice-t">
              {st.err === "save" ? t("Couldn’t save. Try again, and reload the page if it keeps failing.") : failText(st.err)}
            </p>
          ) : null}
          <Button variant="primary" disabled={!ready || pending} onClick={() => void once(save)}>
            {t("Save")}
          </Button>
          {st.edit ? (
            <Button variant="secondary" disabled={pending} onClick={() => setSt({ s: "ready" })}>
              {t("Cancel")}
            </Button>
          ) : null}
        </section>
      ) : null}
      {st.s === "ready" || st.s === "confirm" ? (
        <>
          <Prepare
            kind="seca"
            now={deps.now()}
            needs={
              <>
                <Need
                  icon={<Footprints />}
                  title={t("Take off your shoes and socks")}
                  note={t("Stand on the device barefoot. Your hands and feet touch the metal.")}
                />
                <Need
                  icon={<Ruler />}
                  title={t("Measure your waist and remember the number")}
                  note={t("1 cm above the navel, after a normal breath out. You’ll enter it on the seca screen.")}
                />
              </>
            }
          />
          <Facts p={saved} edit={edit} />
          {st.s === "ready" && st.note === "timeout" ? <p className="h-notice-t">{t("No new measurement came in.")}</p> : null}
          {st.s === "ready" && st.note === "replaced" ? (
            <p className="h-notice-t">{t("You started a new test elsewhere, so this wait has ended.")}</p>
          ) : null}
          {st.s === "ready" && (st.note === "failed" || st.note === "error") ? (
            <p className="h-notice-t">{t("Couldn’t get the result of this measurement.")}</p>
          ) : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={pending} onClick={() => void once(begin)}>
            {pending ? t("Starting…") : t("Start, then put your phone down")}
          </Button>
        </>
      ) : null}
      <Confirm
        open={st.s === "confirm"}
        onOpenChange={(o) => !o && st.s === "confirm" && setSt({ s: "ready" })}
        title={t("Start the test?")}
        description={
          st.s === "confirm" && st.queue > 0
            ? t(
                "The previous person may still be measuring. Make sure no one is on the device before you start. {n, plural, one {# person is} other {# people are}} still waiting ahead of you. Wait your turn to measure.",
                { n: st.queue },
              )
            : t("The previous person may still be measuring. Make sure no one is on the device before you start.")
        }
        cancelLabel={t("Cancel")}
        actionLabel={t("Continue")}
        onAction={() => void once(go)}
      />
      {st.s === "waiting" && st.unsaved ? <NotSaved /> : null}
      {st.s === "waiting" && !st.unsaved ? (
        <SecaDown>
          <p className="h-note">{t("Waiting for the result… {n, number} min so far (up to 10 min)", { n: mins })}</p>
          <Button variant="secondary" className="h-down-x" onClick={() => setAsked(true)}>
            {t("Cancel this test")}
          </Button>
        </SecaDown>
      ) : null}
      <Confirm
        open={asked && st.s === "waiting"}
        onOpenChange={setAsked}
        title={t("Cancel this test?")}
        description={t("The result of this measurement won’t be saved.")}
        cancelLabel={t("Keep waiting")}
        actionLabel={t("Cancel this test")}
        danger
        onAction={() => void cancel()}
      />
      {leave.dialog}
    </div>
  );
}
