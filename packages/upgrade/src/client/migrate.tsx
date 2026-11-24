// 正在迁移, and 迁移完成 on the same page once every step is done: one row a
// step of the model's table, each with how it stands. The steps go on in the
// background whether this page is open or not, so 进入桌面 is always there; it
// only becomes the page's main button once there is nothing left to wait for.

import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import type { Step } from "../model.ts";
import { Crest, roleWord } from "./identity.tsx";
import { useCountUp, useSettled } from "./motion.ts";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

const ROLE = { $ctx: "一行的名字：这个人在城里的身份（居民、协调者、策展人）" };

/**
 * Why the city did not take this device's key as the old identity's (the object layer's LinkRefusal): what the
 * person is to do, with the code for whoever helps them.
 */
function refusedLine(code: string, tId: UpgradeWords["id"]): string {
  if (code === "key-not-current")
    return tId(
      "这台设备上的旧钥匙已经不是这个旧身份现在用的那一把（在别的设备上换过钥匙）。旧版的记录没有重签；请在换过钥匙的那台设备上升级。",
    );
  if (code === "no-did-log")
    return tId(
      "本城从旧版带过来的数据里找不到这个身份的身份日志，所以没能把新身份和旧身份连上，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}",
      { code },
    );
  if (code === "did-log-invalid" || code === "did-log-forked" || code === "did-deactivated")
    return tId("这个旧身份的身份日志没有通过核对，所以没能连上，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}", {
      code,
    });
  return tId("连接新旧身份的那条声明没有通过本城的核对，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：{code}", {
    code,
  });
}

/** How a row says its step stands. */
type Shown =
  | { readonly kind: "done"; readonly text: string }
  | { readonly kind: "wait" | "run"; readonly text: string }
  | { readonly kind: "count"; readonly text: string }
  | { readonly kind: "off" }
  | { readonly kind: "failed"; readonly text: string };

/** A sentence the model gives, in the person's words where the pack has it; as it is otherwise (another party's words). */
function modelSaid(sentence: string, tModel: UpgradeWords["model"]): string {
  try {
    return tModel(sentence);
  } catch {
    return sentence;
  }
}

/** Why a step failed, in a sentence: the model's own, else the one for the city's refusal. */
function failure(step: Step, words: UpgradeWords): string {
  const error = step.id === "intake" ? undefined : step.detail.error;
  if (error !== undefined) return modelSaid(error, words.model);
  const refused = step.id === "standing" || step.id === "records" ? step.detail.refused : undefined;
  return refused === undefined ? words.os("出错") : refusedLine(refused, words.id);
}

/** `count`: how many records the row shows as signed, on its way to the model's number. */
function shownOf(step: Step, count: number, words: UpgradeWords): Shown {
  const { upgrade: t, os: tOs } = words;
  if (step.state === "failed") return { kind: "failed", text: failure(step, words) };
  if (step.state === "offline") return { kind: "off" };
  const done = step.state === "done";
  const waits = step.state === "running" ? "run" : "wait";
  if (step.id === "identity") {
    if (done) return { kind: "done", text: t("已建立") };
    return step.state === "running" && step.detail.registering
      ? { kind: "run", text: t("正在 PLC 注册") }
      : { kind: waits, text: tOs("等待中") };
  }
  if (step.id === "name") {
    return done && step.detail.name !== undefined ? { kind: "done", text: `@${step.detail.name}` } : { kind: waits, text: tOs("等待中") };
  }
  if (step.id === "standing")
    return done ? { kind: "done", text: roleWord(step.detail.roles, words) } : { kind: waits, text: t("等待本城确认") };
  if (step.id === "records") {
    // Signed here; the city takes them in batches: what it has kept so far, until it has them all.
    const sending = step.detail.sending ?? 0;
    if (done && sending > 0) {
      const all = Math.max(step.detail.last, sending);
      return { kind: "count", text: t("正在交给本城 · 本城已收到 {a} / {b}", { a: all - sending, b: all }) };
    }
    if (done) return { kind: "done", text: t("已重签 {b} 条", { b: count }) };
    if (step.state === "running" && step.detail.total > 0) {
      return { kind: "count", text: t("正在重签 {a} / {b}", { a: Math.min(count, step.detail.total), b: step.detail.total }) };
    }
    return { kind: waits, text: tOs("等待中") };
  }
  return done ? { kind: "done", text: t("已恢复") } : { kind: waits, text: tOs("等待中") };
}

function Status({ shown, live, t }: { readonly shown: Shown; readonly live: boolean; readonly t: UpgradeWords["upgrade"] }): ReactNode {
  // Decided once, when it is drawn: a status that came after the list did shows that it changed.
  const [pop] = useState(live);
  const also = pop ? " upg-pop" : "";
  if (shown.kind === "done") {
    return (
      <span className={`upg-pill ok${also}`}>
        <span aria-hidden="true">✓</span>
        {shown.text}
      </span>
    );
  }
  if (shown.kind === "count") {
    return (
      <span className={`upg-doing${also}`}>
        <span className="upg-spin" aria-hidden="true" />
        {shown.text}
      </span>
    );
  }
  if (shown.kind === "off") return <span className={`upg-off${also}`}>{t("离线，联网后继续")}</span>;
  if (shown.kind === "failed") return <span className={`upg-bad${also}`}>{shown.text}</span>;
  return (
    <span className={`upg-pill${also}`}>
      {shown.kind === "run" ? <span className="upg-spin" aria-hidden="true" /> : null}
      {shown.text}
    </span>
  );
}

/** A step's name on its row. */
function label(step: Step, words: UpgradeWords): ReactNode {
  const { upgrade: t, os: tOs, kernel: tKernel, sola: tSola } = words;
  if (step.id === "identity") {
    return (
      <span>
        {tOs("身份号")}
        <small>{t("签名用的钥匙没有变")}</small>
      </span>
    );
  }
  if (step.id === "name") return <span>{tKernel("名字")}</span>;
  if (step.id === "standing") return <span>{t("身份", ROLE)}</span>;
  if (step.id === "records") return <span>{t("你的记录")}</span>;
  // Social Layer's own word for what its grants do (V0.2's sola).
  return <span>{tSola("自动收入")}</span>;
}

/** How far a step is, from 0 to 1, for its part of the progress. */
function fraction(step: Step): number {
  if (step.state === "done") return 1;
  if (step.id !== "records" || step.state !== "running" || step.detail.total <= 0) return 0;
  return Math.max(0, Math.min(1, step.detail.written / step.detail.total));
}

/** Someone the roster does not list, or who left, has no standing to be given back: the row is not drawn, as on the card. */
const drawn = (step: Step): boolean => !(step.id === "standing" && step.state === "done" && !step.detail.resident);

export interface MigrateScreenProps {
  readonly steps: readonly Step[];
  /** To the desktop. */
  readonly leave: () => void;
  readonly words: UpgradeWords;
}

export function MigrateScreen({ steps, leave, words }: MigrateScreenProps): ReactNode {
  const { upgrade: t, id: tId } = words;
  const live = useSettled();
  const records = steps.find((s) => s.id === "records");
  const count = useCountUp(records?.id === "records" ? records.detail.written : 0);
  const rows = steps.filter(drawn);
  const done = steps.length > 0 && steps.every((s) => s.state === "done");
  const waiting = records?.id === "records" ? records.detail.waiting : 0;
  const parts = rows.map(fraction);
  const percent = parts.length === 0 ? 0 : Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length);

  return (
    <>
      {done ? <Crest className={live ? "upg-crest upg-pop" : "upg-crest upg-in"} /> : null}
      <h2 {...enter(0, "upg-mh")}>
        {done ? (
          <span className="upg-tick upg-pop" aria-hidden="true">
            <svg
              aria-hidden="true"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.6 6.3l2.3 2.3 4.5-4.9" />
            </svg>
          </span>
        ) : null}
        <span aria-live="polite">{done ? t("迁移完成") : t("正在迁移")}</span>
      </h2>
      <div
        {...enter(1, done ? "upg-segs done" : "upg-segs")}
        role="progressbar"
        aria-label={t("迁移进度")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        {rows.map((step, i) => (
          <span key={step.id} className={step.state === "running" ? "upg-seg live" : "upg-seg"}>
            <span className="upg-fill" style={{ transform: `scaleX(${parts[i] ?? 0})` } as CSSProperties} />
          </span>
        ))}
      </div>
      <ul className="upg-card upg-rows">
        {rows.map((step, i) => {
          const shown = shownOf(step, count, words);
          return (
            <li
              key={step.id}
              {...enter(i + 2, shown.kind === "failed" ? "upg-row failed" : "upg-row")}
              data-step={step.id}
              data-state={step.state}
            >
              {label(step, words)}
              <span className="upg-stat">
                <Status key={shown.kind} shown={shown} live={live} t={t} />
              </span>
            </li>
          );
        })}
      </ul>
      <p className="upg-note">
        {done
          ? waiting > 0
            ? tId("还有 {waiting} 条要等相关的人也升级后才能补上，以后每次打开会自动补。", { waiting })
            : ""
          : t("可以离开此页，迁移会在后台继续。")}
      </p>
      <button type="button" className={done ? "btn primary upg-wide" : "btn upg-wide"} onClick={leave}>
        {tId("进入桌面")}
      </button>
    </>
  );
}
