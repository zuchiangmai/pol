import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { TopBar } from "../../parts.tsx";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import type { FdProfile, FdView, FetchResult } from "./fd-self-flow.ts";

const t = domain("health");

type State =
  | { s: "loading" }
  | { s: "form"; err?: string }
  | { s: "creating" }
  | { s: "profile_failed" }
  | { s: "ready"; err?: string }
  | { s: "busy" }
  | { s: "down" }
  | { s: "opening" }
  | { s: "open"; name: string | null }
  | { s: "closed" }
  | { s: "error"; code: string };

function stateOf(v: FdView): State {
  if (v.profile.state === "creating") return { s: "creating" };
  if (v.profile.state === "failed") return { s: "profile_failed" };
  const l = v.lease;
  if (!l) return { s: "ready" };
  if (l.state === "opening") return { s: "opening" };
  if (l.state === "open") return { s: "open", name: v.profile.name };
  return l.state === "failed" ? { s: "error", code: l.code ?? "failed" } : { s: "closed" };
}

const failText = (code: string): string => {
  switch (code) {
    case "busy":
      return t("The device is in use. Try again later.");
    case "upstream":
      return t("The device isn’t available right now. Ask a staff member.");
    case "network":
      return t("Can’t reach the server. Check your connection.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "denied":
      return t("Sign in first.");
    default:
      return t("Something went wrong. Try again.");
  }
};

export function FdSelf({
  deps,
  device,
  name,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  name: string;
  back: () => void;
  changed: () => void;
}) {
  const [st, setSt] = useState<State>({ s: "loading" });
  const [got, setGot] = useState(0);
  const [earlier, setEarlier] = useState(0);
  const [unsaved, setUnsaved] = useState(false);
  const mine = useRef(false);
  const [watch, setWatch] = useState(0);
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [gender, setGender] = useState<FdProfile["gender"] | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const alive = useRef(true);

  const onResult = useCallback(
    (r: FetchResult) => {
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "noprofile") return setSt({ s: "form" });
        if (r.code === "network") return;
        return setSt({ s: "error", code: r.code });
      }
      setUnsaved(r.unsaved);
      if (r.taken > 0) {
        if (mine.current) setGot((n) => n + r.taken);
        else setEarlier((n) => n + r.taken);
        changed();
      }
      setSt(stateOf(r.view));
    },
    [changed],
  );

  const register = useCallback(
    async (p: FdProfile) => {
      setSt({ s: "creating" });
      const r = await deps.fd.register(device, p);
      if (!alive.current) return;
      if (!r.ok) {
        setKnown({ birth: false, gender: false });
        return setSt({ s: "form", err: r.code });
      }
      setSt(r.state === "ready" ? { s: "ready" } : { s: "creating" });
      if (r.state === "creating") setWatch((n) => n + 1);
    },
    [deps, device],
  );

  useEffect(() => {
    alive.current = true;
    let live = true;
    void (async () => {
      if (await deps.fd.saved(device)) {
        const r = await deps.fd.check(device);
        if (!live) return;
        if (r.ok && (r.unsaved || deps.fd.following(device, r.view))) setWatch((n) => n + 1);
        if (!r.ok && r.code === "network") return setSt({ s: "error", code: "network" });
        return onResult(r);
      }
      const p = await deps.profile.get();
      if (!live) return;
      if (p.birth) {
        setYear(p.birth.slice(0, 4));
        setMonth(String(Number(p.birth.slice(5, 7))));
      }
      if (p.gender) setGender(p.gender);
      setKnown({ birth: !!p.birth, gender: !!p.gender });
      if (p.birth && p.gender) return void register({ birth: p.birth, gender: p.gender });
      setSt({ s: "form" });
    })();
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, device, register, onResult]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.fd.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const [offline, setOffline] = useState(false);
  const busyHere = st.s === "creating" || st.s === "opening" || st.s === "open";
  useEffect(() => {
    if (!busyHere) return setOffline(false);
    return deps.fd.followDevice(device, {
      visible: deps.visible,
      onVisible: deps.onVisible,
      onState: (x) => setOffline(x === "unavailable"),
    });
  }, [busyHere, deps, device]);

  useEffect(() => {
    if (st.s === "closed" && got > 0 && mine.current) deps.shell.go("health/fd");
  }, [st.s, got, deps]);

  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const testing = pending || unsaved || st.s === "opening" || st.s === "open";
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

  const save = useCallback(async () => {
    if (!gender) return;
    const birth = `${year}-${month.padStart(2, "0")}`;
    await deps.profile.set({ ...(known.birth ? {} : { birth }), ...(known.gender ? {} : { gender }) }).catch(() => {});
    const cur = await deps.profile.get();
    await register({ birth: cur.birth ?? birth, gender: cur.gender ?? gender });
  }, [deps, year, month, gender, known, register]);

  const begin = useCallback(async () => {
    const k = await deps.fd.kind(device);
    if (!alive.current) return;
    if (!k.ok) return setSt({ s: "ready", err: k.code === "network" ? "network" : "server" });
    if (k.kind === "forcedecks" && k.state === "in_use") return setSt({ s: "busy" });
    if (k.kind === "forcedecks" && k.state === "unavailable") return setSt({ s: "down" });
    const r = await deps.fd.start(device);
    if (!alive.current) return;
    if (r.ok) {
      mine.current = true;
      setSt({ s: "opening" });
      return setWatch((n) => n + 1);
    }
    if (r.code === "noprofile") return setSt({ s: "form" });
    if (r.code === "busy") return setSt({ s: "busy" });
    if (r.code === "upstream") return setSt({ s: "down" });
    setSt({ s: "ready", err: r.code });
  }, [deps, device]);

  const thisYear = new Date(deps.now()).getFullYear();
  const filled = (known.birth || (/^\d{4}$/.test(year) && /^\d{1,2}$/.test(month))) && (known.gender || gender !== null);

  return (
    <div className="h-page h-self">
      <TopBar title={deviceTitle("fd")} sub={DEVICE_MODEL.fd} back="page" onBack={back} />
      {name === DEVICE_MODEL.fd ? null : <p className="h-dev">{name}</p>}
      <DevicePhoto kind="forcedecks" />
      {st.s === "loading" ? <p className="h-note">{t("Opening…")}</p> : null}
      {offline && busyHere ? (
        <p className="h-notice-t" role="alert">
          {t("The device is offline. Ask a staff member for help.")}
        </p>
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("The test needs your birth month and sex.")}</h2>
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
          <p className="h-note">
            {t(
              "VALD’s cloud receives your birth month (as the 1st of that month), your sex and a random number, but not your name. During the test, the screen shows a name made of the time the profile was created and 4 random characters, like 20261124200002 K7Q2.",
            )}
          </p>
          {st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={!filled || pending} onClick={() => void once(save)()}>
            {t("Next")}
          </Button>
        </section>
      ) : null}
      {st.s === "creating" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("Creating your profile on the device… This takes about 30 seconds.")}</p>
        </div>
      ) : null}
      {st.s === "profile_failed" ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("The profile wasn’t created. Try again.")}</p>
          <Button onClick={() => void once(save)()}>{t("Try Again")}</Button>
        </div>
      ) : null}
      {st.s === "ready" || st.s === "busy" || st.s === "down" || st.s === "closed" ? (
        <>
          {st.s === "busy" ? <p className="h-notice-t">{t("The device is in use. Try again later.")}</p> : null}
          {st.s === "down" ? <p className="h-notice-t">{t("The device isn’t available right now. Ask a staff member.")}</p> : null}
          {st.s === "closed" ? <p className="h-notice-t">{t("The test has ended.", { $ctx: "device check closed" })}</p> : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          {st.s === "ready" && !st.err ? <p className="h-note">{t("You can start the test now.")}</p> : null}
          <Button variant="primary" disabled={pending || st.s === "down"} onClick={() => void once(begin)()}>
            {pending ? t("Starting…") : st.s === "busy" ? t("Try Again") : t("Start Test")}
          </Button>
        </>
      ) : null}
      {st.s === "opening" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("Opening the test screen…")}</p>
        </div>
      ) : null}
      {st.s === "open" ? (
        <section className="h-card">
          <h2>{t("Use the device’s screen.")}</h2>
          <ol className="h-steps">
            <li>{t("Stay off VALD ForceDecks and select Zero Platforms.")}</li>
            <li>{t("Step onto VALD ForceDecks and stand still.")}</li>
            <li>{t("Select Start Recording, do your test movement, then stand still.")}</li>
            <li>{t("Select Stop Recording, then Analyse & Save.")}</li>
          </ol>
          {st.name ? <p className="h-notice-t">{t("Check that the name at the top of the screen is {name}.", { name: st.name })}</p> : null}
          <p className="h-note">
            {t("You choose which test to do. Choose it on the device’s screen, or leave Auto Detect on and the device detects it.")}
          </p>
          <p className="h-note">{t("After you save, the result appears here automatically.")}</p>
        </section>
      ) : null}
      {unsaved ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("Results received, not saved on this device yet. Trying again…")}</p>
          <p className="h-note">{t("Keep this page open")}</p>
        </div>
      ) : null}
      {earlier > 0 && got === 0 ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{t("Results from an earlier test have arrived.")}</p>
          <Button variant="secondary" onClick={() => deps.shell.go("health/fd")}>
            {t("View Results")}
          </Button>
        </div>
      ) : null}
      {got > 0 ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">
            {got === 1 ? t("The result of this test has arrived.") : t("Results of {n, number} tests have arrived.", { n: got })}
          </p>
          <Button variant="primary" onClick={() => deps.shell.go("health/fd")}>
            {t("View Results")}
          </Button>
        </div>
      ) : null}
      {st.s === "error" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setSt({ s: "ready" })}>{t("Try Again")}</Button>
        </div>
      ) : null}
    </div>
  );
}
