import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { failText } from "../../identity.tsx";
import { Confirm, TopBar } from "../../parts.tsx";
import { birthLabel, ethnicityLabel, sexLabel } from "../../personal.tsx";
import { isComplete, type Profile as Saved } from "../../profile.ts";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { C, WAIST_MAX, WAIST_MIN, waistOf } from "./seca-model.ts";
import { ETHNICITIES, type Ethnicity, POLL_MS, type Profile, WAIT_MS } from "./seca-self-flow.ts";

const DAY_MS = 86_400_000;
const STALE_DAYS = 30;

const t = domain("health");

function SecaSteps() {
  return (
    <>
      <p className="h-notice-t">{t("Take off your socks before measuring. Stand on the device barefoot.")}</p>
      <ol className="h-steps">
        <li>{t("Choose Start Test, then step onto the device.")}</li>
        <li>{t("After about 10 to 20 seconds, “BIA” appears on the device’s screen. Then select the check mark at the bottom right.")}</li>
        <li>{t("When the screen says “Authorized personnel only,” select the check mark at the bottom right.")}</li>
        <li>
          {t(
            "On the “Date of birth” screen, enter your date of birth and select the check mark below. The device then submits the data (Submitting data).",
          )}
        </li>
        <li>{t("The report appears here within about 30 seconds after the data is submitted. If it doesn’t, refresh the page.")}</li>
      </ol>
    </>
  );
}

function WaistField({
  value,
  set,
  bad,
  hint,
  now,
  inputRef,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  set: (v: string) => void;
  bad: boolean;
  hint: { cm: number; at: number } | null;
  now: number;
}) {
  const id = useId();
  const days = hint ? Math.floor((now - hint.at) / DAY_MS) : 0;
  return (
    <section className="h-card h-seca-waist">
      <label className="h-field" htmlFor={`${id}-w`}>
        <span>{t("Waist (optional)")}</span>
      </label>
      <span className="h-unit-in">
        <input
          ref={inputRef}
          id={`${id}-w`}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          placeholder="82"
          value={value}
          onChange={(e) => set(e.target.value)}
          aria-invalid={bad ? "true" : undefined}
          aria-describedby={bad ? `${id}-e ${id}-h` : `${id}-h`}
        />
        <span aria-hidden="true">cm</span>
      </span>
      {bad ? (
        <p className="h-warn" data-tone="bad" id={`${id}-e`}>
          {t("Enter a whole number from {lo, number} to {hi, number}.", { lo: WAIST_MIN, hi: WAIST_MAX })}
        </p>
      ) : null}
      <p className="h-note" id={`${id}-h`}>
        {t("Measure 1 cm above the navel, after a normal breath out. Needed to work out visceral fat (VAT).")}
      </p>
      {hint && value.trim() === "" ? (
        <div className="h-seca-hint">
          <Button variant="secondary" onClick={() => set(String(hint.cm))}>
            {t("Use {n, number} cm from {date}", { n: hint.cm, date: fmt.date(hint.at, "medium") })}
          </Button>
          {days > STALE_DAYS ? <p className="h-note">{t("Your waist may have changed. Measure it again first.")}</p> : null}
        </div>
      ) : null}
    </section>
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
      <Button variant="ghost" onClick={edit}>
        {t("Edit details")}
      </Button>
    </div>
  );
}

type State =
  | { s: "loading" }
  | { s: "form"; err?: string; edit?: boolean }
  | { s: "registering" }
  | { s: "ready"; note?: "timeout" | "replaced" | "failed" | "error"; err?: string }
  | { s: "confirm"; queue: number; waist: number | null }
  | { s: "waiting"; since: number; unsaved?: boolean };

export function SecaSelf({ deps, device, back, changed }: { deps: Deps; device: string; back: () => void; changed: () => void }) {
  const [st, setSt] = useState<State>({ s: "loading" });
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [gender, setGender] = useState<Profile["gender"] | null>(null);
  const [eth, setEth] = useState<Ethnicity | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const [saved, setSaved] = useState<Saved>({});
  const [waist, setWaist] = useState("");
  const [waistBad, setWaistBad] = useState(false);
  const [hint, setHint] = useState<{ cm: number; at: number } | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const waistRef = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(deps.now());
  const alive = useRef(true);
  const register = useCallback(
    async (p: Profile) => {
      setSt({ s: "registering" });
      const r = await deps.seca.register(p);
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
      if (await deps.seca.idp()) {
        const since = await deps.seca.pending().catch(() => null);
        if (since !== null) setSent(await deps.seca.sentWaist().catch(() => null));
        return live && setSt(since === null ? { s: "ready" } : { s: "waiting", since });
      }
      if (p.birth) {
        setYear(p.birth.slice(0, 4));
        setMonth(String(Number(p.birth.slice(5, 7))));
      }
      if (p.gender) setGender(p.gender);
      if (p.ethnicity) setEth(p.ethnicity);
      setKnown({ birth: !!p.birth, gender: !!p.gender });
      if (isComplete(p)) return void register(p);
      setSt({ s: "form" });
    })();
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, register]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const o = await deps.db.open();
        if (o.state !== "ready") return;
        const row = (await deps.db.rpc.latest()).find((r) => r.code === C.wc);
        const cm = typeof row?.value === "number" ? Math.round(row.value * 100) : null;
        if (live && row && cm !== null && cm >= WAIST_MIN && cm <= WAIST_MAX) setHint({ cm, at: row.start_ms });
      } catch {}
    })();
    return () => {
      live = false;
    };
  }, [deps]);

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
        return deps.shell.go("health/seca");
      }
      if (r.state === "unsaved") {
        got = true;
        setSt({ s: "waiting", since: waiting, unsaved: true });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      if (r.state === "waiting" || r.state === "error") {
        if (!got && deps.now() - waiting > WAIT_MS) return setSt({ s: "ready", note: "timeout" });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      setSt(r.state === "cancelled" ? { s: "ready" } : { s: "ready", note: r.state === "none" ? "failed" : r.state });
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
    if (!gender || !eth) return;
    const patch = {
      ethnicity: eth,
      ...(known.birth ? {} : { birth: `${year}-${month.padStart(2, "0")}` }),
      ...(known.gender ? {} : { gender }),
    };
    await deps.profile.set(patch).catch(() => {});
    const cur = await deps.profile.get();
    setSaved(cur);
    const p = { birth: cur.birth ?? `${year}-${month.padStart(2, "0")}`, gender: cur.gender ?? gender, ethnicity: eth };
    if (await deps.seca.idp()) return void (alive.current && setSt({ s: "ready" }));
    await register(p);
  }, [deps, year, month, gender, eth, register, known]);

  const edit = useCallback(() => {
    if (saved.birth) {
      setYear(saved.birth.slice(0, 4));
      setMonth(String(Number(saved.birth.slice(5, 7))));
    }
    if (saved.gender) setGender(saved.gender);
    if (saved.ethnicity) setEth(saved.ethnicity);
    setKnown({ birth: false, gender: false });
    setSt({ s: "form", edit: true });
  }, [saved]);

  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const testing = pending || st.s === "waiting";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);
  const once = useCallback(
    <A extends unknown[]>(f: (...a: A) => Promise<void>) =>
      async (...a: A) => {
        if (working.current) return;
        working.current = true;
        setPending(true);
        try {
          await f(...a);
        } finally {
          working.current = false;
          if (alive.current) setPending(false);
        }
      },
    [],
  );
  const go = useCallback(
    async (cm: number | null) => {
      const r = await deps.seca.start(device, cm ?? undefined);
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "waist") return setWaistBad(true);
        return setSt(r.code === "noprofile" ? { s: "form" } : { s: "ready", err: r.code });
      }
      setSent(cm);
      setSt({ s: "waiting", since: deps.now() });
    },
    [deps, device],
  );

  const begin = useCallback(async () => {
    const cm = waistOf(waist);
    if (cm === "bad") {
      setWaistBad(true);
      waistRef.current?.focus();
      return;
    }
    setWaistBad(false);
    const w = await deps.seca.shouldWarn();
    if (!alive.current) return;
    if (w.warn) setSt({ s: "confirm", queue: w.queue, waist: cm });
    else await go(cm);
  }, [deps, go, waist]);

  const cancel = useCallback(async () => {
    setSent(null);
    setSt({ s: "ready" });
    await deps.seca.cancel();
  }, [deps]);

  const thisYear = new Date(deps.now()).getFullYear();
  const ready = /^\d{4}$/.test(year) && /^\d{1,2}$/.test(month) && gender !== null && eth !== null;
  const mins = st.s === "waiting" ? Math.max(0, Math.floor((now - st.since) / 60_000)) : 0;

  return (
    <div className="h-page h-self">
      <TopBar title={deviceTitle("seca")} sub={DEVICE_MODEL.seca} back="page" onBack={back} />
      <DevicePhoto kind="seca" />
      {st.s === "loading" ? <p className="h-note">{t("Opening…")}</p> : null}
      {st.s === "registering" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("Registering, please wait…")}</p>
          <p className="h-note">{t("The first time, your details are registered on the device. This usually takes 10 to 20 seconds.")}</p>
        </div>
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("Before You Measure")}</h2>
          <p className="h-note">{t("Used to calculate body composition. You only need to fill this in once.")}</p>
          {known.birth ? null : (
            <>
              <label className="h-field">
                <span>{t("Year of birth")}</span>
                <select value={year} onChange={(e) => setYear(e.target.value)}>
                  <option value="">{t("Choose")}</option>
                  {Array.from({ length: thisYear - 1900 + 1 }, (_, k) => thisYear - k).map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
              <label className="h-field">
                <span>{t("Month of birth")}</span>
                <select value={month} onChange={(e) => setMonth(e.target.value)}>
                  <option value="">{t("Choose")}</option>
                  {Array.from({ length: 12 }, (_, k) => k + 1).map((m) => (
                    <option key={m} value={String(m)}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {known.gender ? null : (
            <fieldset className="h-seg">
              <legend>{t("Sex")}</legend>
              {(["Male", "Female"] as const).map((g) => (
                <Button key={g} variant={gender === g ? "primary" : "secondary"} aria-pressed={gender === g} onClick={() => setGender(g)}>
                  {g === "Male" ? t("Male") : t("Female")}
                </Button>
              ))}
            </fieldset>
          )}
          <fieldset className="h-seg">
            <legend>{t("Ethnicity")}</legend>
            {ETHNICITIES.map((e) => (
              <Button key={e} variant={eth === e ? "primary" : "secondary"} aria-pressed={eth === e} onClick={() => setEth(e)}>
                {ethnicityLabel(e)}
              </Button>
            ))}
          </fieldset>
          {st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={!ready || pending} onClick={() => void once(save)()}>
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
          <Facts p={saved} edit={edit} />
          <WaistField
            inputRef={waistRef}
            value={waist}
            set={(v) => {
              setWaist(v);
              setWaistBad(false);
            }}
            bad={waistBad}
            hint={hint}
            now={now}
          />
          {st.s === "ready" && st.note === "timeout" ? <p className="h-notice-t">{t("No new measurement came in.")}</p> : null}
          {st.s === "ready" && st.note === "replaced" ? (
            <p className="h-notice-t">{t("You started a new test elsewhere, so this wait has ended.")}</p>
          ) : null}
          {st.s === "ready" && (st.note === "failed" || st.note === "error") ? (
            <p className="h-notice-t">{t("Couldn’t get the result of this measurement.")}</p>
          ) : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={pending} onClick={() => void once(begin)()}>
            {pending ? t("Starting…") : t("Start Test")}
          </Button>
        </>
      ) : null}
      <Confirm
        open={st.s === "confirm"}
        onOpenChange={(o) => !o && st.s === "confirm" && setSt({ s: "ready" })}
        title={t("Start the test?")}
        description={
          st.s === "confirm" && st.queue > 0
            ? `${t("The previous person may still be measuring. Make sure no one is on the device before you start.")} ${t("{n, plural, one {# person is} other {# people are}} still waiting ahead of you. Wait your turn to measure.", { n: st.queue })}`
            : t("The previous person may still be measuring. Make sure no one is on the device before you start.")
        }
        cancelLabel={t("Cancel")}
        actionLabel={t("Continue")}
        onAction={() => void once(go)(st.s === "confirm" ? st.waist : null)}
      />
      {st.s === "waiting" && st.unsaved ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("Results received, not saved on this device yet. Trying again…")}</p>
          <p className="h-note">{t("Keep this page open")}</p>
        </div>
      ) : null}
      {st.s === "waiting" && !st.unsaved ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("Step onto the device and follow these steps.")}</p>
          {sent !== null ? (
            <p className="h-note">
              <b>{t("Waist sent: {n, number} cm", { n: sent })}</b> {t("To change it, stop waiting, then start the test again.")}
            </p>
          ) : null}
          <SecaSteps />
          <p className="h-note">{t("Waiting for the result… {n, number} min so far (up to 10 min)", { n: mins })}</p>
          <Button variant="secondary" onClick={() => void cancel()}>
            {t("Stop Waiting")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
