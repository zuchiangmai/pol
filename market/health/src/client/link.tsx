import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { Fail, Join, Received } from "./link-flow.ts";
import { Banner, QrBox, TopBar } from "./parts.tsx";

const t = domain("health");

const failText = (code: Fail["code"]): string => {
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
    default:
      return t("Couldn’t connect. Start again.");
  }
};

/** 连接其他设备：选这台是出示码还是扫码 */
export function LinkHub({ deps, back }: { deps: Deps; back: () => void }) {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void deps.account
      .get(false)
      .then((a) => live && setHas(!!a))
      .catch(() => live && setHas(false));
    return () => {
      live = false;
    };
  }, [deps]);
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
        <Button disabled={!has} onClick={() => deps.shell.go("health/link/give")}>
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
  | { s: "done" }
  | { s: "fail"; code: Fail["code"] };

/** 新设备：出示连接码 */
export function LinkJoin({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<JoinState>({ s: "starting" });
  const [round, setRound] = useState(0);
  const join = useRef<Join | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is what 重新开始 changes, to start a new link
  useEffect(() => {
    let stopped = false;
    void (async () => {
      const j = await deps.link.join();
      join.current = j;
      if (stopped) return;
      setSt({ s: "showing", svg: await deps.qr(j.text), text: j.text });
      const r = await deps.link.wait(j, () => stopped);
      if (stopped) return;
      if (!r.ok) return setSt({ s: "fail", code: r.code });
      const mine = await deps.account.get(false);
      setSt({ s: "check", got: r.got, replaces: !!mine && mine.id !== r.got.account });
    })();
    return () => {
      stopped = true;
    };
  }, [deps, round]);

  const confirm = async (got: Received, replaces: boolean) => {
    if (replaces) {
      await deps.inbox.pollOnce().catch(() => undefined);
      await deps.fd.catchUp().catch(() => 0);
    }
    await deps.link.adopt(got);
    await deps.forgetAccount();
    setSt({ s: "done" });
  };

  const copy = async (text: string) =>
    deps.shell.toast((await deps.copy(text).catch(() => false)) ? t("Copied") : t("Couldn’t copy. Copy it manually."));

  return (
    <div className="h-page h-id">
      <TopBar title={t("Show Connection Code")} back="page" onBack={back} />
      {st.s === "starting" ? <p className="h-note">{t("Preparing…")}</p> : null}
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
      <p className="h-note">
        {t(
          "Scan this code with your earlier device to connect this new device. After it’s connected, data can move between the devices with Local Network Sync on the same network, or with Backup and Switching Devices.",
        )}
      </p>
    </div>
  );
}

type GiveState =
  | { s: "idle" }
  | { s: "confirm"; link: { channel: string; pk: Uint8Array } }
  | { s: "sending" }
  | { s: "sent"; check: string }
  | { s: "fail"; code: Fail["code"] };

/** 已在使用的设备：扫描连接码 */
export function LinkGive({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<GiveState>({ s: "idle" });
  const scan = () =>
    deps.scan(
      t("Scan the new device’s connection code"),
      t("On the new device, open PhysiMind → More → Connect Another Device → Show Connection Code. You can also paste the code."),
      (code) => {
        const link = deps.link.read(code);
        if (!link) return t("This isn’t a PhysiMind connection code.");
        setSt({ s: "confirm", link });
        return true;
      },
    );
  const give = async (link: { channel: string; pk: Uint8Array }) => {
    setSt({ s: "sending" });
    const r = await deps.link.give(link);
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
      {st.s === "sending" ? <p className="h-note">{t("Sending…")}</p> : null}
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
