import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import type { AiFailCode, ChannelInfo } from "../lib/ai/protocol.ts";
import type { Check } from "../lib/ai/trust.ts";
import { TopBar } from "../parts.tsx";
import { AiError } from "./ai-client.ts";

const t = domain("health");

export function checkLabel(id: string): string {
  switch (id) {
    case "id-1":
      return t("The gateway is confirmed to run on Intel TDX trusted hardware");
    case "id-2":
      return t("Confirmed where the gateway's keys sit in the attestation");
    case "id-3":
      return t("The proof has not expired");
    case "id-4":
      return t("The gateway's program version is recorded");
    case "id-5a":
      return t("The gateway's keys come from the pinned dstack KMS");
    case "id-5b":
      return t("The keys' signature chain leads to the KMS root");
    case "id-5c":
      return t("The keys in the attestation match those the gateway publishes");
    case "id-5d":
      return t("This code version is on the on-chain allow list");
    case "id-5e":
      return t("The allow-list contract is owned by Phala's multisig");
    case "id-6":
      return t("The encrypted channel ends inside this gateway's trusted hardware");
    case "up-0":
      return t("The model node's evidence is complete and not expired");
    case "up-1":
      return t("The model node is confirmed to run on TDX hardware with debug mode off");
    case "up-1t":
      return t("Intel says the model node’s security updates are out of date");
    case "up-2":
      return t("The model node's signing address and TLS key are bound into its attestation");
    case "up-3":
      return t("The gateway connects to exactly this verified model node");
    case "up-4":
      return t("The model node runs exactly the code its hardware measured");
    case "up-c0":
      return t("The model node is one of Phala's known node apps");
    case "up-c1":
      return t("This code version is on the on-chain allow list");
    case "up-c2":
      return t("The allow-list contract is owned by Phala's multisig");
    case "up-k1":
      return t("The model node's keys come from an allowed KMS");
    case "up-k2":
      return t("The model node's certificate chain is bound to its app");
    case "up-5":
      return t("The model node's GPUs pass NVIDIA attestation");
    case "receipt-1":
    case "receipt-2":
      return t("The receipt is signed by the verified gateway key");
    case "receipt-3":
      return t("The request in the receipt is exactly the one sent");
    case "receipt-4":
      return t("The answer in the receipt is exactly the one received");
    case "upstream-1":
      return t("The receipt records the model node's verification");
    case "pin":
      return t("The answer came from the pinned, verified node");
    default:
      return id;
  }
}

export function failLabel(code: AiFailCode | "receipt"): string {
  switch (code) {
    case "network":
      return t("Can't reach the AI service, check the network");
    case "gateway":
    case "custody":
      return t("Phala's gateway hardware or code did not pass verification");
    case "upstream":
      return t("No model node passes verification right now. Try again later");
    case "auth":
      return t("The key is invalid or was disabled. Check it in the Phala console, or use another key");
    case "quota":
      return t(
        "This key's budget is used up, or the Phala account has no balance left. Raise the budget or add credits in the Phala console",
      );
    case "rate":
      return t(
        "Requests went over this key's rate limit. Try again in a minute; if it keeps happening, raise the limit in the Phala console",
      );
    case "shared":
      return t("The free quota is unavailable for now; try again later, or add your own Phala API key in the Health Assistant settings");
    case "session":
      return t("The pinned model node expired, please retry");
    case "e2ee":
    case "receipt":
      return t("The answer's encryption or receipt did not verify; it was discarded");
    case "cancelled":
      return t("Cancelled");
    default:
      return t("The AI service failed, please try again later");
  }
}

const statusText = (s: Check["status"]) =>
  s === "pass" ? t("Passed") : s === "fail" ? t("Failed") : s === "skip" ? t("Not checked") : t("Note");

function Checks({ list }: { list: Check[] }) {
  const seen = new Map<string, Check>();
  for (const c of list) {
    const was = seen.get(c.id);
    if (!was || c.status === "fail" || (c.status === "skip" && was.status === "pass")) seen.set(c.id, c);
  }
  return (
    <ul className="h-ai-checks">
      {[...seen.values()].map((c) => (
        <li key={c.id} data-s={c.status}>
          <span className="h-ai-st">{statusText(c.status)}</span>
          <span>
            {checkLabel(c.id)}
            <small> {c.id}</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

const when = (ms: number) => fmt.dateTime(ms);

export function AiTrust({ deps, back }: { deps: Deps; back: () => void }) {
  const [info, setInfo] = useState<ChannelInfo | null>(deps.ai.client.last());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<AiError | null>(null);
  const verify = async (fresh: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setInfo(await deps.ai.client.channel(fresh));
    } catch (e) {
      setErr(e instanceof AiError ? e : new AiError("crash", String(e)));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (deps.ai.client.last()) return;
    setBusy(true);
    deps.ai.client
      .channel(false)
      .then(setInfo, (e: unknown) => setErr(e instanceof AiError ? e : new AiError("crash", String(e))))
      .finally(() => setBusy(false));
  }, [deps]);

  return (
    <div className="h-page h-ai">
      <TopBar title={t("AI security verification")} back="page" onBack={back} />
      <div className="h-actions">
        <Button disabled={busy} onClick={() => void verify(true)}>
          {busy ? t("Verifying the AI service…") : t("Verify again")}
        </Button>
      </div>
      {err ? (
        <section className="h-card" role="alert">
          <p className="h-warn">{failLabel(err.code)}</p>
          <p className="h-help h-ai-why">{err.message}</p>
          {err.checks.length ? <Checks list={err.checks} /> : null}
        </section>
      ) : null}
      {info ? (
        <>
          <section className="h-card">
            <h2>{t("Phala gateway")}</h2>
            <p className="h-help">{t("Verified: {at}; valid until {until}", { at: when(info.at), until: when(info.notAfter) })}</p>
            <p className="h-help h-ai-mono">
              {t("Code version (compose-hash): {hash}", { hash: info.composeHash })} ·{" "}
              {info.reviewed ? t("Reviewed") : t("Not reviewed (allowed on chain)")}
            </p>
            {info.source ? <p className="h-help h-ai-mono">{t("Source: {src}", { src: info.source })}</p> : null}
            <Checks list={info.gateway} />
          </section>
          {info.pinned.map((p) => (
            <section className="h-card" key={p.id}>
              <h2>{t("Model node")}</h2>
              <p className="h-help h-ai-mono">{t("Model: {model}", { model: info.model })}</p>
              <p className="h-help h-ai-mono">
                {p.endpoint} · {t("Valid until {until}", { until: when(p.expiresAt) })}
              </p>
              <Checks list={p.checks} />
            </section>
          ))}
        </>
      ) : null}
      <section className="h-card">
        <h2>{t("Trust assumptions:")}</h2>
        <ul className="h-ai-list">
          <li>{t("Intel's and NVIDIA's root certificates.")}</li>
          <li>{t("Phala's 2-of-3 multisig, which can approve new gateway versions.")}</li>
          <li>{t("Phala's central KMS used by the model nodes.")}</li>
          <li>{t("Environment variable values and the origin of the model weights are outside the attestation.")}</li>
        </ul>
      </section>
    </div>
  );
}
