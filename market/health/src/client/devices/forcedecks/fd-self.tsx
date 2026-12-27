import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronsUp, UserCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BoneTicket, Placeholder } from "../../bones.tsx";
import type { Deps } from "../../deps.ts";
import { Failed, TopBar, Waiting } from "../../parts.tsx";
import { holdScreen } from "../live.ts";
import { DEVICES, deviceTitle } from "../registry.tsx";
import { BirthFields, birthFrom, birthParts, failText, NO_BIRTH, NotSaved, SexField, Unreadable, useOnce } from "../station-parts.tsx";
import { useStampBook } from "../visit/book.ts";
import { useChime } from "../visit/chime.ts";
import { Finish } from "../visit/finish.tsx";
import { useLeave } from "../visit/leave.tsx";
import { measuredBefore, outcomeOf } from "../visit/outcome.ts";
import { PhoneDown } from "../visit/phone-down.tsx";
import { Need, Prepare } from "../visit/ticket.tsx";
import type { FdProfile, FdView, FetchResult } from "./fd-self-flow.ts";

const t = domain("health");

const SLOW_MS = 3 * 60_000;

const SHOWN_MS = 30 * 60_000;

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
  | { s: "error"; code: string; lease?: number };

function stateOf(v: FdView, dismissed: number | null): State {
  if (v.profile.state === "creating") return { s: "creating" };
  if (v.profile.state === "failed") return { s: "profile_failed" };
  const l = v.lease;
  if (!l) return { s: "ready" };
  if (l.state === "opening") return { s: "opening" };
  if (l.state === "open") return { s: "open", name: v.profile.name };
  if (l.state === "closed") return { s: "closed" };
  return l.since === dismissed ? { s: "ready" } : { s: "error", code: l.code ?? "failed", lease: l.since };
}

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
  const [lease, setLease] = useState<number | null>(null);
  const [aside, setAside] = useState<number | null>(null);
  const [ids, setIds] = useState<readonly string[]>([]);
  const [label, setLabel] = useState<string | null>(null);
  const [earlier, setEarlier] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const mine = useRef(false);
  const dismissed = useRef<number | null>(null);
  const [watch, setWatch] = useState(0);
  const [bad, setBad] = useState(false);
  const [born, setBorn] = useState(NO_BIRTH);
  const [gender, setGender] = useState<FdProfile["gender"] | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const alive = useRef(true);

  const register = useCallback(
    async (p: FdProfile) => {
      setSt({ s: "creating" });
      const r = await deps.fd.register(device, p).catch(() => ({ ok: false as const, code: "failed" }));
      if (!alive.current) return;
      if (!r.ok) {
        setKnown({ birth: false, gender: false });
        return setSt({ s: "form", err: r.code });
      }
      setLabel(r.label);
      setSt(r.state === "ready" ? { s: "ready" } : { s: "creating" });
      if (r.state === "creating") setWatch((n) => n + 1);
    },
    [deps, device],
  );

  const fromProfile = useCallback(async () => {
    const p = await deps.profile.get().catch(() => null);
    if (!alive.current) return;
    if (!p) return setSt({ s: "error", code: "failed" });
    setBorn(birthParts(p.birth));
    if (p.gender) setGender(p.gender);
    setKnown({ birth: !!p.birth, gender: !!p.gender });
    if (p.birth && p.gender) return register({ birth: p.birth, gender: p.gender });
    setSt({ s: "form" });
  }, [deps, register]);

  const onResult = useCallback(
    (r: FetchResult) => {
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "noprofile") return void fromProfile().catch(() => alive.current && setSt({ s: "error", code: "failed" }));
        if (r.code === "network") return setSt((cur) => (cur.s === "loading" ? { s: "error", code: "network" } : cur));
        return setSt({ s: "error", code: r.code });
      }
      setUnsaved(r.unsaved);
      setLabel(r.view.profile.label);
      setLease(r.view.lease?.since ?? null);
      if (r.bad > 0) setBad(true);
      if (r.taken > 0) {
        if (mine.current) setIds((was) => [...was, ...r.ids]);
        else setEarlier(true);
        changed();
      }
      setSt(stateOf(r.view, dismissed.current));
    },
    [changed, fromProfile],
  );

  useEffect(() => {
    alive.current = true;
    let live = true;
    void (async () => {
      const kept = await deps.fd.saved(device);
      if (!live) return;
      if (kept) setWatch((n) => n + 1);
      else await fromProfile();
    })().catch(() => live && setSt({ s: "error", code: "failed" }));
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, device, fromProfile]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.fd.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const slow = st.s === "creating" || st.s === "opening";
  useEffect(() => {
    if (!slow) return;
    const timer = setTimeout(() => setSt({ s: "error", code: "network" }), SLOW_MS);
    return () => clearTimeout(timer);
  }, [slow]);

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

  const { results } = useStampBook();
  const fresh = lease === null ? ids : ids.filter((id) => !measuredBefore(results.fd ?? [], id, lease));
  const late = earlier || fresh.length < ids.length;
  const test = {
    kind: "fd" as const,
    device,
    ids: fresh,
    since: (earlier || st.s === "closed") && lease !== null && lease !== aside && deps.now() - lease < SHOWN_MS ? lease : null,
  };
  const ended = (st.s === "open" || st.s === "closed") && (fresh.length > 0 || outcomeOf(results, test) !== null);
  const [pending, once] = useOnce();
  const testing = pending || unsaved || st.s === "opening" || st.s === "open";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);
  const using = (st.s === "opening" || st.s === "open") && !ended;
  useEffect(() => (using ? holdScreen() : undefined), [using]);
  const leave = useLeave(using, back);
  const chime = useChime();
  const more = () => {
    setAside(lease);
    setIds([]);
    if (st.s === "closed") setSt({ s: "ready" });
  };
  const save = useCallback(async () => {
    const birth = birthFrom(born, deps.now());
    if ((!known.birth && !birth) || (!known.gender && !gender)) return;
    try {
      await deps.profile.set({ ...(known.birth || !birth ? {} : { birth }), ...(known.gender || !gender ? {} : { gender }) });
    } catch {
      return setSt({ s: "form", err: "save" });
    }
    await fromProfile();
  }, [deps, born, gender, known, fromProfile]);

  const begin = useCallback(async () => {
    chime();
    const k = await deps.deviceKind(device);
    if (!alive.current) return;
    if (!k.ok) return setSt({ s: "ready", err: k.code === "network" ? "network" : "server" });
    if (k.kind === "forcedecks" && k.state === "in_use") return setSt({ s: "busy" });
    if (k.kind === "forcedecks" && k.state === "unavailable") return setSt({ s: "down" });
    const r = await deps.fd.start(device).catch(() => ({ ok: false as const, code: "failed" }));
    if (!alive.current) return;
    if (r.ok) {
      setBad(false);
      mine.current = true;
      setAside(lease);
      setIds([]);
      setEarlier(false);
      setSt({ s: "opening" });
      return setWatch((n) => n + 1);
    }
    if (r.code === "noprofile") return fromProfile();
    if (r.code === "busy") return setSt({ s: "busy" });
    if (r.code === "upstream") return setSt({ s: "down" });
    setSt({ s: "ready", err: r.code });
  }, [deps, device, fromProfile, chime, lease]);

  const retry = () => {
    if (st.s === "error" && st.lease !== undefined) {
      dismissed.current = st.lease;
      return setSt({ s: "ready" });
    }
    setSt({ s: "loading" });
    void deps.fd.saved(device).then(
      (kept) => (kept ? setWatch((n) => n + 1) : fromProfile()),
      () => setSt({ s: "error", code: "failed" }),
    );
  };
  const filled = (known.birth || birthFrom(born, deps.now()) !== null) && (known.gender || gender !== null);

  return (
    <div className="h-page h-self">
      <TopBar title={deviceTitle("fd")} sub={DEVICES.fd.model} back="page" onBack={leave.back} />
      {name === DEVICES.fd.model ? null : <p className="h-dev">{name}</p>}
      {ended ? (
        <Finish
          deps={deps}
          test={test}
          again={
            <Button variant="secondary" onClick={more}>
              {t("Test again")}
            </Button>
          }
        />
      ) : null}
      {st.s === "loading" ? (
        <Placeholder title={t("Opening…")}>
          <BoneTicket />
        </Placeholder>
      ) : null}
      {offline && busyHere ? (
        <p className="h-notice-t" role="alert">
          {t("The device is offline. Ask a staff member for help.")}
        </p>
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("The test needs your birth month and sex.")}</h2>
          {known.birth ? null : <BirthFields value={born} onChange={setBorn} now={deps.now()} />}
          {known.gender ? null : <SexField value={gender} onChange={setGender} />}
          <p className="h-note">
            {t(
              "VALD’s cloud receives your birth month (as the 1st of that month), your sex and a random number, but not your name. During the test, the screen shows a name made of the time the profile was created and 4 random characters, like 20261124200002 K7Q2.",
            )}
          </p>
          {st.err ? (
            <p className="h-notice-t">
              {st.err === "save" ? t("Couldn’t save. Try again, and reload the page if it keeps failing.") : failText(st.err)}
            </p>
          ) : null}
          <Button variant="primary" disabled={!filled || pending} onClick={() => void once(save)}>
            {t("Next")}
          </Button>
        </section>
      ) : null}
      {st.s === "creating" ? <Waiting title={t("Creating your profile on the device… This takes about 30 seconds.")} /> : null}
      {st.s === "profile_failed" ? (
        <Failed title={t("The profile wasn’t created. Try again.")} retry={() => void once(fromProfile)} />
      ) : null}
      {!ended && (st.s === "ready" || st.s === "busy" || st.s === "down" || st.s === "closed") ? (
        <>
          <Prepare
            kind="fd"
            now={deps.now()}
            needs={
              <>
                <Need
                  icon={<ChevronsUp />}
                  title={t("Jump straight up as high as you can, 3 times")}
                  note={t("Land and stand still before the next one. You can also choose another test on the device’s screen.")}
                />
                {label ? (
                  <Need
                    icon={<UserCheck />}
                    title={t("After you start, the name at the top of the device’s screen should end in {label}", { label })}
                    note={t("If it doesn’t, stay off the plates and ask the staff.")}
                  />
                ) : null}
              </>
            }
          />
          {st.s === "busy" ? <p className="h-notice-t">{t("The device is in use. Try again later.")}</p> : null}
          {st.s === "down" ? <p className="h-notice-t">{t("The device isn’t available right now. Ask a staff member.")}</p> : null}
          {st.s === "closed" ? <p className="h-notice-t">{t("The test has ended.", { $ctx: "device check closed" })}</p> : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={pending} onClick={() => void once(begin)}>
            {pending ? t("Starting…") : st.s === "busy" || st.s === "down" ? t("Try Again") : t("Start, then put your phone down")}
          </Button>
        </>
      ) : null}
      {st.s === "opening" ? <Waiting title={t("Opening the test screen…")} /> : null}
      {st.s === "open" && !ended ? (
        <PhoneDown
          check={
            label ? (
              <p className="h-down-c">
                <small>{t("The name at the top of the screen should end in")}</small>
                <b>{label}</b>
                {st.name ? <small>{st.name}</small> : null}
                <small>{t("If it doesn’t, stay off the plates and ask the staff.")}</small>
              </p>
            ) : null
          }
          steps={[
            { text: t("Stay off the plates and tap this"), keys: [{ name: "Zero Platforms" }] },
            { text: t("Step on, stand still and tap this"), keys: [{ name: "Start Recording" }] },
            { text: t("Jump as high as you can 3 times, standing still after each") },
            { text: t("Tap these two in order"), keys: [{ name: "Stop Recording" }, { name: "Analyse & Save" }] },
          ]}
        >
          {leave.button}
        </PhoneDown>
      ) : null}
      {leave.dialog}
      {unsaved ? <NotSaved /> : null}
      {bad ? <Unreadable /> : null}
      {late && !ended ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{t("Results from an earlier test have arrived.")}</p>
          <Button variant="secondary" onClick={() => deps.shell.go("health/fd")}>
            {t("View Results")}
          </Button>
        </div>
      ) : null}
      {st.s === "error" ? <Failed title={failText(st.code)} retry={retry} /> : null}
    </div>
  );
}
