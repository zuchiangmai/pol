import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { Banner, Failed, QrBox, TopBar, Waiting } from "../parts.tsx";
import type { Fail, Received } from "./link-flow.ts";

const t = domain("health");

type FailCode = Fail["code"] | "failed";

const failText = (code: FailCode): string => {
  switch (code) {
    case "network":
      return t("Can’t reach the service desk. Check your network and try again.");
    case "expired":
      return t("Timed out. Start again.");
    case "busy":
      return t("Couldn’t connect. Start again.");
    case "invalid":
      return t("What was received isn’t valid. Start again.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "failed":
      return t("Couldn’t finish. Try again.");
    default:
      return t("Couldn’t connect. Start again.");
  }
};

export function LinkHub({ deps, back }: { deps: Deps; back: () => void }) {
  const [has, setHas] = useState<boolean | "failed" | null>(null);
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is how Try Again asks once more
  useEffect(() => {
    let live = true;
    void deps.account
      .get(false)
      .then((a) => live && setHas(!!a))
      .catch(() => live && setHas("failed"));
    return () => {
      live = false;
    };
  }, [deps, again]);
  return (
    <div className="h-page h-id">
      <TopBar title={t("Connect Another Device")} back="page" onBack={back} />
      <p className="h-help">{t("Your devices can sync data with each other on the same local network.")}</p>
      <section className="h-card">
        <h2>{t("This Is a New Device")}</h2>
        <p className="h-help">{t("Get data from another device.")}</p>
        <Button variant="primary" onClick={() => deps.shell.go("health/link/join")}>
          {t("Show Connection Code")}
        </Button>
      </section>
      <section className="h-card">
        <h2>{t("This Device Is Already in Use")}</h2>
        <p className="h-help">{t("Send data to another device.")}</p>
        {has === false ? (
          <p className="h-warn">
            {t(
              "This device doesn’t have a PhysiMind identity to send yet. Choose Show Connection Code and scan it with your earlier device.",
            )}
          </p>
        ) : null}
        {has === "failed" ? <Failed title={t("Can’t read the data.")} retry={() => setAgain((n) => n + 1)} /> : null}
        <Button disabled={has !== true} onClick={() => deps.shell.go("health/link/give")}>
          {t("Scan Connection Code")}
        </Button>
      </section>
    </div>
  );
}

type JoinState =
  | { s: "starting" }
  | { s: "showing"; svg: string; text: string }
  | { s: "check"; got: Received; replaces: boolean }
  | { s: "saving" }
  | { s: "done" }
  | { s: "fail"; code: FailCode };

async function fetchLast(deps: Deps): Promise<void> {
  const seca = async () => {
    if ((await deps.seca.pending()) !== null) await deps.seca.poll();
  };
  for (const take of [
    () => deps.inbox.pollOnce(),
    () => deps.fd.catchUp(true),
    () => deps.bike.catchUp(),
    () => deps.dynamo.catchUp(),
    seca,
  ])
    await take().catch(() => undefined);
}

export function LinkJoin({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<JoinState>({ s: "starting" });
  const [round, setRound] = useState(0);
  const left = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is what Start Over changes, to start a new link
  useEffect(() => {
    let stopped = false;
    void (async () => {
      const j = await deps.link.join();
      if (stopped) return;
      setSt({ s: "showing", svg: await deps.qr(j.text), text: j.text });
      const r = await deps.link.wait(j, () => stopped);
      if (stopped) return;
      if (!r.ok) return setSt({ s: "fail", code: r.code });
      const mine = await deps.account.get(false);
      if (!stopped) setSt({ s: "check", got: r.got, replaces: !!mine && mine.id !== r.got.account });
    })().catch(() => {
      if (!stopped) setSt({ s: "fail", code: "failed" });
    });
    return () => {
      stopped = true;
    };
  }, [deps, round]);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const confirm = async (got: Received, replaces: boolean) => {
    setSt({ s: "saving" });
    try {
      if (replaces) await fetchLast(deps);
      if (left.current) return;
      await deps.link.adopt(got);
      await deps.forgetAccount();
      if (!left.current) setSt({ s: "done" });
    } catch {
      if (!left.current) setSt({ s: "fail", code: "failed" });
    }
  };

  const copy = async (text: string) =>
    deps.shell.toast((await deps.copy(text).catch(() => false)) ? t("Copied") : t("Couldn’t copy. Copy it manually."));

  return (
    <div className="h-page h-id">
      <TopBar title={t("Show Connection Code")} back="page" onBack={back} />
      {st.s === "starting" ? (
        <div className="h-qr h-qr-wait">
          <Waiting title={t("Preparing…")} soon />
        </div>
      ) : null}
      {st.s === "showing" ? (
        <>
          <QrBox svg={st.svg} label={t("Connection code")} />
          <Banner>
            {t(
              "On your earlier device, open PhysiMind → More → Connect Another Device → Scan Connection Code, then scan this code. If it can’t scan, copy the connection code below and paste it on that device.",
            )}
          </Banner>
          <div className="h-copy">
            <code>{st.text}</code>
            <Button variant="ghost" onClick={() => void copy(st.text)}>
              {t("Copy")}
            </Button>
          </div>
          <p className="h-note">{t("Waiting for the other device…")}</p>
        </>
      ) : null}
      {st.s === "check" ? (
        <section className="h-card">
          <h2>{t("Verification code")}</h2>
          <p className="h-check">{st.got.check}</p>
          <p className="h-help">
            {t("Make sure this matches what the other device shows. If it doesn’t, cancel. Someone may have scanned your code first.")}
          </p>
          {st.replaces ? (
            <p className="h-help">
              {t("This device’s identity code will change to the other device’s. Results this device hasn’t received yet won’t arrive.")}
            </p>
          ) : null}
          <Button variant="primary" onClick={() => void confirm(st.got, st.replaces)}>
            {t("They match, connect")}
          </Button>
          <Button variant="ghost" onClick={back}>
            {t("Cancel")}
          </Button>
        </section>
      ) : null}
      {st.s === "saving" ? (
        <>
          <Waiting title={t("Connecting…")} />
          <Button variant="ghost" onClick={back}>
            {t("Cancel")}
          </Button>
        </>
      ) : null}
      {st.s === "done" ? (
        <>
          <Banner tone="ok">{t("Connected. Both devices now use the same identity code.")}</Banner>
          <Button onClick={back}>{t("Done")}</Button>
        </>
      ) : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setRound((n) => n + 1)}>{t("Start Again")}</Button>
        </div>
      ) : null}
      {st.s === "starting" || st.s === "showing" ? (
        <p className="h-note">
          {t(
            "Scan this code with your earlier device to connect this new device. After it’s connected, data can move between the devices with Local Network Sync on the same network, or with Backup and Switching Devices.",
          )}
        </p>
      ) : null}
    </div>
  );
}

type GiveState =
  | { s: "idle" }
  | { s: "confirm"; link: { channel: string; pk: Uint8Array } }
  | { s: "sending" }
  | { s: "sent"; check: string }
  | { s: "fail"; code: FailCode };

export function LinkGive({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<GiveState>({ s: "idle" });
  const scan = () =>
    deps.scan(
      t("Scan the new device’s connection code"),
      t("On the new device, open PhysiMind → More → Connect Another Device → Show Connection Code. You can also paste the code."),
      (code) => {
        const link = deps.link.read(code);
        if (!link) return t("Code not recognized. Use a PhysiMind connection code.");
        setSt({ s: "confirm", link });
        return true;
      },
    );
  const give = async (link: { channel: string; pk: Uint8Array }) => {
    setSt({ s: "sending" });
    const r = await deps.link.give(link).catch(() => ({ ok: false as const, code: "failed" as const }));
    setSt(r.ok ? { s: "sent", check: r.check } : { s: "fail", code: r.code });
  };

  return (
    <div className="h-page h-id">
      <TopBar title={t("Scan Connection Code")} back="page" onBack={back} />
      {st.s === "idle" ? (
        <section className="h-card">
          <p className="h-help">
            {t(
              "Connect a new device. After it’s connected, data can move between the devices with Local Network Sync on the same network, or with Backup and Switching Devices.",
            )}
          </p>
          <Button variant="primary" onClick={scan}>
            {t("Scan the new device’s connection code")}
          </Button>
        </section>
      ) : null}
      {st.s === "confirm" ? (
        <section className="h-card">
          <p className="h-help">
            {t("The device showing this code will use your PhysiMind identity. Continue only if it’s your own device")}
          </p>
          <Button variant="primary" onClick={() => void give(st.link)}>
            {t("Continue")}
          </Button>
          <Button variant="ghost" onClick={() => setSt({ s: "idle" })}>
            {t("Cancel")}
          </Button>
        </section>
      ) : null}
      {st.s === "sending" ? <Waiting title={t("Sending…")} /> : null}
      {st.s === "sent" ? (
        <section className="h-card">
          <h2>{t("Verification code")}</h2>
          <p className="h-check">{st.check}</p>
          <p className="h-help">{t("Check these digits on the new device. If they match, confirm on the new device.")}</p>
          <Button onClick={back}>{t("Done")}</Button>
        </section>
      ) : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setSt({ s: "idle" })}>{t("Start Again")}</Button>
        </div>
      ) : null}
    </div>
  );
}
