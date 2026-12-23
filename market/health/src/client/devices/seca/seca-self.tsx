import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { failText } from "../../identity.tsx";
import { Confirm, TopBar } from "../../parts.tsx";
import { birthLabel, ethnicityLabel, sexLabel } from "../../personal.tsx";
import { isComplete, type Profile as Saved } from "../../profile.ts";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { ETHNICITIES, type Ethnicity, POLL_MS, type Profile, WAIT_MS } from "./seca-self-flow.ts";

const t = domain("health");

function SecaSteps() {
  return (
    <>
      <p className="h-notice-t">{t("Take off your socks before measuring. Stand on the device barefoot.")}</p>
      <ol className="h-steps">
        <li>{t("Choose Start Test, then step onto the device.")}</li>
        <li>
          {t(
            "When your weight appears, select the cm field with the waist icon (the lower one, not the one above it) and enter your waist. After about 10 to 20 seconds, “BIA” appears. Then select the check mark at the bottom right.",
          )}
        </li>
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
  | { s: "confirm"; queue: number }
  | { s: "waiting"; since: number; unsaved?: boolean };

export function SecaSelf({ deps, device, back, changed }: { deps: Deps; device: string; back: () => void; changed: () => void }) {
  const [st, setSt] = useState<State>({ s: "loading" });
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [gender, setGender] = useState<Profile["gender"] | null>(null);
  const [eth, setEth] = useState<Ethnicity | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const [saved, setSaved] = useState<Saved>({});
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
  const go = useCallback(async () => {
    const r = await deps.seca.start(device);
    if (!alive.current) return;
    if (!r.ok) return setSt(r.code === "noprofile" ? { s: "form" } : { s: "ready", err: r.code });
    setSt({ s: "waiting", since: deps.now() });
  }, [deps, device]);

  const begin = useCallback(async () => {
    const w = await deps.seca.shouldWarn();
    if (!alive.current) return;
    if (w.warn) setSt({ s: "confirm", queue: w.queue });
    else await go();
  }, [deps, go]);

  const cancel = useCallback(async () => {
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
          <p className="h-note">
            {t(
              "Before you start, measure your waist with a tape: 1 cm above the navel, after a normal breath out. You’ll enter it on the seca screen.",
            )}
          </p>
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
        onAction={() => void once(go)()}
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
