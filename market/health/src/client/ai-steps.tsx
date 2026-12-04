import { domain } from "@pol/locale/words";
import { Check, LoaderCircle, Minus, ShieldCheck, ShieldX, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { checkLabel } from "./ai-trust.tsx";
import { addStep, type StepRow } from "./chat-run.ts";
import type { Step } from "./lib/ai/protocol.ts";

const t = domain("health");

type Group = "gateway" | "nodes" | "wire" | "receipt";

const GROUPS: readonly Group[] = ["gateway", "nodes", "wire", "receipt"];

const groupOf = (id: string): Group =>
  id.startsWith("up-") || id === "nodes"
    ? "nodes"
    : id === "seal" || id === "send" || id === "stream"
      ? "wire"
      : id.startsWith("receipt") || id === "upstream-1" || id === "pin"
        ? "receipt"
        : "gateway";

function groupName(g: Group): string {
  switch (g) {
    case "gateway":
      return t("Gateway");
    case "nodes":
      return t("Nodes");
    case "wire":
      return t("Encryption");
    default:
      return t("Receipt");
  }
}

function groupDoing(g: Group): string {
  switch (g) {
    case "gateway":
      return t("Verifying the gateway's trusted hardware");
    case "nodes":
      return t("Verifying the model nodes");
    case "wire":
      return t("Sending and receiving, encrypted");
    default:
      return t("Checking the signed receipt");
  }
}

function groupTech(g: Group): string {
  switch (g) {
    case "gateway":
      return "Intel TDX · dstack KMS · Base";
    case "nodes":
      return "Intel TDX · NVIDIA GPU CC";
    case "wire":
      return "X25519 · AES-256-GCM · HKDF-SHA256";
    default:
      return "Ed25519 · JCS · SHA-256";
  }
}

function stageLabel(s: StepRow): string {
  switch (s.id) {
    case "attest":
      return t("Fetch the gateway's hardware attestation");
    case "custody":
      return t("Check the gateway key's custody and on-chain authorization");
    case "cached":
      return t("Reuse the verification this device completed at {time}", { time: s.detail ? new Date(s.detail).toLocaleTimeString() : "" });
    case "nodes":
      return t("Pin the model nodes that pass every check");
    case "seal":
      return t("Encrypt the request on this device with the gateway's verified public key");
    case "send":
      return t("Send only to the pinned nodes");
    case "stream":
      return t("Receive the answer and decrypt it piece by piece");
    case "receipt":
      return t("Fetch the gateway-signed receipt and check it item by item");
    default:
      return checkLabel(s.id);
  }
}

const worst = (list: readonly Step["status"][]): Step["status"] =>
  list.includes("fail") ? "fail" : list.includes("run") ? "run" : list.includes("skip") ? "skip" : "pass";

/** Collects a call's steps (chat-run.ts addStep). */
export function useSteps(): { steps: StepRow[]; push: (s: Step) => void; reset: () => void; started: number } {
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [started, setStarted] = useState(() => Date.now());
  const push = useCallback((s: Step) => setSteps((list) => addStep(list, s)), []);
  const reset = useCallback(() => {
    setSteps([]);
    setStarted(Date.now());
  }, []);
  return { steps, push, reset, started };
}

function Icon({ status }: { status: Step["status"] }) {
  if (status === "run") return <LoaderCircle aria-hidden="true" />;
  if (status === "pass") return <Check aria-hidden="true" />;
  if (status === "fail") return <X aria-hidden="true" />;
  return <Minus aria-hidden="true" />;
}

const nodeCount = (r: StepRow): { pass: number; all: number } | null => {
  if (!r.byNode) return null;
  const all = Object.values(r.byNode);
  return { pass: all.filter((s) => s === "pass").length, all: all.length };
};

function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function CheckRow({ s }: { s: StepRow }) {
  const n = nodeCount(s);
  return (
    <li data-s={s.status}>
      <Icon status={s.status} />
      <span
        title={[stageLabel(s), n ? t("{pass}/{all} nodes", n) : "", s.detail && s.id !== "cached" && !n ? s.detail : ""]
          .filter(Boolean)
          .join(" ")}
      >
        {stageLabel(s)}
        {n ? <small>{t("{pass}/{all} nodes", n)}</small> : null}
        {s.detail && s.id !== "cached" && !n ? <code>{s.detail}</code> : null}
      </span>
    </li>
  );
}

const STUCK_PX = 4;

function StepLog({ steps, stopped }: { steps: readonly StepRow[]; stopped: boolean }) {
  const box = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  });
  const sorted = GROUPS.flatMap((g) => steps.filter((s) => groupOf(s.id) === g));
  return (
    <ol
      ref={box}
      className="h-seal-list h-seal-log"
      data-stopped={stopped ? "" : undefined}
      aria-label={t("Verification log")}
      onScroll={(e) => {
        const el = e.currentTarget;
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < STUCK_PX;
      }}
    >
      {sorted.map((s, i) => {
        const g = groupOf(s.id);
        const prev = sorted[i - 1];
        return (
          <Fragment key={s.id}>
            {!prev || groupOf(prev.id) !== g ? (
              <li className="h-seal-stage" data-s="info" title={`${groupName(g)} ${groupTech(g)}`}>
                {groupName(g)} <code>{groupTech(g)}</code>
              </li>
            ) : null}
            <CheckRow s={s} />
          </Fragment>
        );
      })}
    </ol>
  );
}

/**
 * The verification seal shown while the AI works: four stages (the gateway's hardware, the model nodes, the encrypted
 * exchange, the signed receipt) as a bar that fills, and a log of the checks that only grows. `folded`
 * shows only its summary line, which opens to every check; the answer uses it once text arrives.
 */
export function AiSteps({ steps, started, folded = false }: { steps: readonly StepRow[]; started: number; folded?: boolean }) {
  const running = steps.some((s) => s.status === "run");
  const failed = steps.some((s) => s.status === "fail");
  const now = useClock(running && !failed);
  const [ended, setEnded] = useState<number | null>(null);
  useEffect(() => setEnded(running && !failed ? null : (e) => e ?? Date.now()), [running, failed]);
  const passed = steps.filter((s) => s.status === "pass").length;
  const secs = (Math.max(0, (ended ?? now) - started) / 1000).toFixed(1);
  const rows = (g: Group) => steps.filter((s) => groupOf(s.id) === g);
  const current = [...GROUPS].reverse().find((g) => rows(g).length) ?? "gateway";
  const title = failed ? t("Verification failed, stopped") : running ? groupDoing(current) : t("{n} checks passed", { n: passed });
  const head = (
    <>
      <span className="h-seal-mark" data-s={failed ? "fail" : running ? "run" : "pass"}>
        {failed ? <ShieldX aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
      </span>
      <span className="h-seal-t">{title}</span>
      <span className="h-seal-time">{t("{secs} s", { secs })}</span>
    </>
  );
  const all = (
    <div className="h-seal-all">
      {GROUPS.map((g) =>
        rows(g).length ? (
          <section key={g} aria-label={groupName(g)}>
            <p>
              {groupName(g)} <code>{groupTech(g)}</code>
            </p>
            <ol className="h-seal-list">
              {rows(g).map((s) => (
                <CheckRow key={s.id} s={s} />
              ))}
            </ol>
          </section>
        ) : null,
      )}
    </div>
  );
  if (folded)
    return (
      <details className="h-seal" data-folded="">
        <summary className="h-seal-h">{head}</summary>
        {all}
      </details>
    );
  return (
    <section className="h-seal" aria-label={t("Verification")} aria-live="polite" aria-busy={running}>
      <p className="h-seal-h">{head}</p>
      <ol className="h-seal-bar">
        {GROUPS.map((g) => {
          const list = rows(g);
          const s = list.length ? worst(list.map((r) => r.status)) : "wait";
          return (
            <li key={g} data-s={s} aria-current={g === current && running ? "step" : undefined}>
              <i />
              <span>
                {groupName(g)}
                {list.length ? <b>{list.filter((r) => r.status === "pass").length}</b> : null}
                {s === "fail" ? <em>{t("Didn’t pass")}</em> : null}
              </span>
            </li>
          );
        })}
      </ol>
      <StepLog steps={steps} stopped={failed} />
    </section>
  );
}
