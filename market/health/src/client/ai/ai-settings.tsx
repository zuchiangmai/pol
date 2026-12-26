import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { BookOpen, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Bar, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Confirm, Failed, RowButton, TopBar } from "../parts.tsx";
import type { AiUsage, VerifyResult, VerifyStep } from "./ai-flow.ts";
import { checkLabel, failLabel } from "./ai-trust.tsx";

const t = domain("health");

const stepText = (s: VerifyStep): string =>
  s === "channel"
    ? t("Verifying Phala's hardware and code…")
    : s === "call"
      ? t("Sending an encrypted probe request with this key…")
      : t("Checking the receipt…");

const stepName = (s: VerifyStep): string =>
  s === "channel" ? t("Verify the AI service") : s === "call" ? t("Probe request") : t("Receipt check");

export const aiPrivacy = (): string[] => [
  t("Your connection to the AI is end-to-end encrypted: no one but you can read what you and the AI exchange."),
  t("This privacy design rests on one assumption: that Intel's and NVIDIA's certificates are secure."),
  t(
    "Because of a limit of the web version, GPU evidence is currently passed to NVIDIA for checking through the PhysiMind backend, so PhysiMind can see your IP address (but cannot link it to any other data).",
  ),
  t(
    "Verifying the end-to-end encryption also contacts Intel's certificate service and Ethereum chain nodes from time to time, and they can see your IP too.",
  ),
  t("PhysiMind's servers cannot see reports, questions or answers."),
];

export function AiSettings({ deps, db, back }: { deps: Deps; db: boolean; back: () => void }) {
  const [has, setHas] = useState<{ model: string } | null | undefined>(undefined);
  const [lost, setLost] = useState(false);
  const [shared, setShared] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [lib, setLib] = useState<{ docs: number; packs: number } | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [step, setStep] = useState<VerifyStep | null>(null);
  const [failed, setFailed] = useState<Extract<VerifyResult, { ok: false }> | null>(null);
  const load = useCallback(async () => {
    const k = await deps.ai.key().catch(() => undefined);
    setLost(k === undefined);
    setHas(k === undefined ? undefined : k ? { model: k.model } : null);
    setShared(await deps.ai.hasShared().catch(() => false));
    setUsage(await deps.ai.usage().catch(() => null));
    setLib(
      await Promise.all([deps.db.rpc.libList(), deps.db.rpc.libSubs()]).then(
        ([l, subs]) => ({ docs: l.length, packs: subs.filter((x) => x.picked !== null).length }),
        () => null,
      ),
    );
  }, [deps]);
  useEffect(() => {
    if (db) void load();
  }, [db, load]);

  const save = async () => {
    setFailed(null);
    const r = await deps.ai.saveKey(draft, setStep).finally(() => setStep(null));
    if (!r.ok) return setFailed(r);
    setDraft("");
    setEditing(false);
    deps.shell.toast(t("Key verified and saved"));
    await load();
  };
  const [asking, setAsking] = useState(false);
  const remove = async () => {
    try {
      await deps.ai.removeKey();
      deps.shell.toast(t("Key removed"));
    } catch {
      deps.shell.toast(t("Couldn’t delete. Try again, and reload the page if it keeps failing."), true);
    }
    await load();
  };
  const busy = step !== null;
  const showForm = has === null || editing;

  return (
    <div className="h-page h-ai">
      <TopBar title={t("Health Assistant")} back="page" onBack={back} />
      <p className="h-help">{t("Cryptographic proofs keep your data private: no one but you can get it.")}</p>
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title={t("Delete the Phala API key?")}
        description={
          shared
            ? t(
                "The Health Assistant goes back to the free quota PhysiMind provides. The key itself stays in your Phala account; disable it in the Phala console if you no longer use it.",
              )
            : t(
                "The Health Assistant needs a key again after this. The key itself stays in your Phala account; disable it in the Phala console if you no longer use it.",
              )
        }
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete")}
        danger
        onAction={() => {
          setAsking(false);
          void remove();
        }}
      />
      <section className="h-card">
        <h2>{t("Phala API key")}</h2>
        {has === null && shared ? (
          <p className="h-help">
            {t("You are on the free quota PhysiMind provides. For a steady experience, add your own Phala API key.")}
          </p>
        ) : null}
        {has ? (
          <p className="h-ai-key" data-on="">
            {t("Set ✓ · Phala")}
          </p>
        ) : null}
        {lost ? (
          <Failed title={t("Can’t read the data.")} retry={() => void load()} />
        ) : has === undefined ? (
          <Placeholder title={t("Opening…")}>
            <Bar w="92%" h={40} />
            {shared === false ? null : <Bar w="96%" h={59} />}
            <Bar h={230} />
          </Placeholder>
        ) : showForm ? (
          <>
            <details className="h-ai-how" open={!has}>
              <summary>{t("How to get a Phala API key")}</summary>
              <ol>
                <li>
                  {t("Sign up for Phala Cloud: ")}
                  <a href="https://cloud.phala.com" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com
                  </a>
                </li>
                <li>
                  {t("Open the Billing page and add credit with Top up: ")}
                  <a href="https://cloud.phala.com/billing" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com/billing
                  </a>
                </li>
                <li>
                  {t("Open the AI Keys page, create an API key and paste it below: ")}
                  <a href="https://cloud.phala.com/ai-keys" target="_blank" rel="noopener noreferrer">
                    cloud.phala.com/ai-keys
                  </a>
                </li>
              </ol>
            </details>
            <Input
              label={t("Phala API key")}
              type="password"
              autoComplete="off"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={busy}
            />
            <div className="h-actions">
              <Button variant="primary" disabled={busy || draft.trim().length < 8} onClick={() => void save()}>
                {t("Verify and save")}
              </Button>
              {has ? (
                <Button variant="ghost" disabled={busy} onClick={() => (setEditing(false), setDraft(""), setFailed(null))}>
                  {t("Cancel")}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="h-actions">
            <Button onClick={() => setEditing(true)}>{t("Change key")}</Button>
            <Button variant="ghost" onClick={() => setAsking(true)}>
              {t("Remove key")}
            </Button>
          </div>
        )}
        {step ? (
          <p className="h-help" role="status">
            {stepText(step)}
          </p>
        ) : null}
        {failed ? (
          <div role="alert">
            <p className="h-warn">
              {failed.step === "save"
                ? t("The key passed verification but couldn't be stored on this device: {why}", { why: failed.detail })
                : t('"{step}" did not pass, the key was not saved: {why}', { step: stepName(failed.step), why: failLabel(failed.code) })}
            </p>
            {failed.checks
              .filter((c) => c.status === "fail")
              .map((c) => (
                <p className="h-help" key={`${c.id}-${c.detail ?? ""}`}>
                  {checkLabel(c.id)}
                  {c.detail ? ` · ${c.detail}` : ""}
                </p>
              ))}
            {failed.detail && failed.step !== "save" ? <p className="h-help">{failed.detail}</p> : null}
          </div>
        ) : null}
      </section>
      <ul className="h-rows">
        <li>
          <RowButton
            icon={<BookOpen />}
            label={t("Reference Library")}
            value={
              lib === null
                ? ""
                : lib.docs || lib.packs
                  ? [
                      lib.packs ? t("{n, plural, one {# library} other {# libraries}}", { n: lib.packs }) : null,
                      lib.docs ? t("{n, plural, one {# document} other {# documents}}", { n: lib.docs }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : t("Add")
            }
            onClick={() => deps.shell.go("health/ai/library")}
          />
        </li>
        <li>
          <RowButton
            icon={<ShieldCheck />}
            label={t("AI security verification")}
            value={t("View")}
            onClick={() => deps.shell.go("health/ai/trust")}
          />
        </li>
      </ul>
      {usage && usage.calls ? (
        <p className="h-help">
          {t("This month on this device: {calls} calls, {tokens} tokens, about ${cost}", {
            calls: fmt.number(usage.calls),
            tokens: fmt.number(usage.prompt + usage.completion),
            cost: fmt.number(usage.cost, { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
          })}
        </p>
      ) : null}
      <section className="h-card">
        <h2>{t("About data privacy")}</h2>
        <ul className="h-ai-list">
          {aiPrivacy().map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
