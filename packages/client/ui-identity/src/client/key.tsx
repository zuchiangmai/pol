// 保存恢复密钥 (/new/key), after Signal's recovery key screens
// (MessageBackupsKeyEducationScreen, then the key and the ways to keep it,
// then the key brought back), as the owner drew it on 2026-11-22: what it is
// and how to keep it; 保存恢复密钥 with two ways side by side, 密码管理器 first
// and chosen, 恢复单图片 the other (keeping.tsx); 确认存好了 from where it was
// kept (the password manager's entry, the pasted key, or the picture's QR
// code); and 你拿得回这把密钥 with how to keep it once more. Shown when this
// device holds a recovery key not yet shown kept: right after 新建身份, and for
// the did:zu an upgrade made, whose screens say the key is new and the old
// version's no longer used. The browser's own offer to save a password is not
// counted on (remember.tsx says why); the person files the key themselves.
//
// The screen is this page's own state, afresh at each visit: going back
// leaves the page, and it starts again from the first screen.

import type { MainProps, Source } from "@pol/ui";
import { type ReactNode, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { Stages, stageNames } from "./journey.tsx";
import { Manager, Prove, SheetSave, type SheetTools, type Way, Ways } from "./keeping.tsx";
import { type Chrome, IdentityPage } from "./page.tsx";

export interface KeyFace extends Chrome {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly ready: Source<boolean>;
    /** Opened by the upgrade for the did:zu it made: the key is new, and the old version's is no longer used. */
    readonly upgraded: Source<boolean>;
    /** Opened by 新建身份 for the identity it made: the third of its four parts, and 入城 after it. */
    readonly joining: Source<boolean>;
  };
  /** The recovery key as the person saves it; undefined when this device does not keep it. */
  readonly recoveryKey: () => string | undefined;
  /** Checks the key brought back; on a match it is kept (person.ts confirm). */
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** Once it is shown kept, or when there is nothing to keep: back where the person came from. */
  readonly done: () => void;
  /** Copies `text`; false when the browser would not. */
  readonly copy: (text: string) => Promise<boolean>;
  /** What the clipboard holds; undefined when the browser does not say. */
  readonly paste: () => Promise<string | undefined>;
  /** The 恢复单: made, kept and read back. */
  readonly sheet: SheetTools;
}

export type KeyProps = MainProps<KeyFace, "pol-identity">;
type Step = "learn" | "save" | "check" | "kept";

export function KeyPage(props: KeyProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, words } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  const [stepState, setStepState] = useState<{ readonly move: number; readonly step: Step }>({ move, step: "learn" });
  const step = stepState.move === move ? stepState.step : "learn";
  const setStep = (next: Step): void => setStepState({ move, step: next });
  const onStepBack = step === "save" ? () => setStep("learn") : step === "check" ? () => setStep("save") : undefined;
  return (
    <IdentityPage
      title={words.kernel("恢复密钥")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      {ready ? <Flow key={move} {...props} step={step} setStep={setStep} /> : null}
    </IdentityPage>
  );
}

const ICONS = {
  lock: (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="5" y="11" width="14" height="9" rx="2.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  ),
  share: (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="8" />
      <path d="M6.5 6.5l11 11" />
    </svg>
  ),
  devices: (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="5" width="13" height="10" rx="2" />
      <rect x="15" y="9" width="6" height="11" rx="1.5" />
    </svg>
  ),
  key: (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M17 6l3 3M14.5 8.5l2 2" />
    </svg>
  ),
};

/** How to keep it, each line with its picture (owner 2026-11-21: 「UIUX设计提醒保管好」). */
export function Tips({ lines }: { readonly lines: readonly (readonly [keyof typeof ICONS, string])[] }): ReactNode {
  return (
    <ul className="id-tips">
      {lines.map(([icon, line]) => (
        <li key={line}>
          <i>{ICONS[icon]}</i>
          {line}
        </li>
      ))}
    </ul>
  );
}

function Flow(props: KeyProps & { readonly step: Step; readonly setStep: (next: Step) => void }): ReactNode {
  const { recoveryKey, done, usePerson, useUpgraded, useJoining, step, setStep, words, t } = props;
  const [way, setWay] = useState<Way>("manager");
  const upgraded = useUpgraded((u) => u);
  const joining = useJoining((j) => j);
  /** 新建身份's parts at the top, while this page is the third of them. */
  const head = (part: number): ReactNode =>
    joining ? <Stages at="key" part={part} names={stageNames(t)} label={t("新建身份的进度")} /> : null;
  const person = usePerson((p) => p);
  const key = recoveryKey();
  const save = (): void => {
    if (key === undefined) done();
    else setStep("save");
  };
  if (!person) return null;
  if (step === "save" && key !== undefined)
    return <Save {...props} head={head(0.45)} person={person} keyText={key} way={way} onWay={setWay} onNext={() => setStep("check")} />;
  if (step === "check")
    return (
      <div className="id-stack kp">
        {head(0.75)}
        <h2>{t("确认存好了")}</h2>
        <p className="muted">{t("从你刚才存的地方取回来。")}</p>
        <Prove {...props} person={person} way={way} onWay={setWay} tools={props.sheet} onProved={() => setStep("kept")}>
          <button className="btn link" type="button" onClick={() => setStep("save")}>
            {t("回去再存一次")}
          </button>
        </Prove>
      </div>
    );
  if (step === "kept")
    return (
      <div className="id-stack kp">
        {head(1)}
        <span className="kp-ok" aria-hidden="true">
          ✓
        </span>
        <h2>{t("好了，你拿得回这把密钥")}</h2>
        <p className="muted">{t("刚才确认过：你存的那一份是对的。")}</p>
        <Tips
          lines={[
            ["share", t("恢复单别发到群里，也别发给别人")],
            ["lock", t("任何人问你要，都不要给")],
            ["key", t("我们会偶尔请你再确认一次")],
          ]}
        />
        <button className="btn primary" type="button" onClick={done}>
          {joining ? t("继续") : t("完成")}
        </button>
      </div>
    );
  const tips: readonly (readonly [keyof typeof ICONS, string])[] = [
    ["lock", t("存在你自己找得到的地方")],
    ["share", t("不要发给任何人，客服也不会问你要")],
    ["devices", t("不要只放在这台设备上")],
  ];
  return (
    <div className="id-stack kp">
      {head(0.15)}
      <span className="kp-hero" aria-hidden="true">
        {ICONS.key}
      </span>
      <h2>{upgraded ? t("你的新恢复密钥") : words.kernel("恢复密钥")}</h2>
      <p className="muted">{t("换设备或设备丢失时，只有它能找回你的身份。")}</p>
      {upgraded ? (
        <div className="id-note">
          <b>{t("原来的恢复密钥不再使用")}</b>
          <p>{t("上一个版本的密钥以后不要再用。换设备或设备丢失时，请用这把新的恢复密钥找回身份。")}</p>
        </div>
      ) : null}
      <Tips lines={tips} />
      <button className="btn primary" type="button" onClick={save}>
        {t("继续")}
      </button>
    </div>
  );
}

function Save({
  head,
  person,
  keyText: recoveryKey,
  way,
  onWay,
  onNext,
  copy,
  sheet,
  words,
  t,
}: KeyProps & {
  readonly head: ReactNode;
  readonly person: Person;
  readonly keyText: string;
  readonly way: Way;
  readonly onWay: (way: Way) => void;
  readonly onNext: () => void;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const [kept, setKept] = useState(false);
  return (
    <div className="id-stack kp">
      {head}
      <h2>{t("保存恢复密钥")}</h2>
      <p className="muted">{t("选一种方式存好。下一步会请你取回来确认。")}</p>
      <Ways way={way} onWay={onWay} t={t} />
      {way === "manager" ? (
        <>
          <Manager
            person={person}
            recoveryKey={recoveryKey}
            site={sheet.site}
            copy={copy}
            onCopied={() => setCopied(true)}
            words={words}
            t={t}
          />
          <button className="btn primary" type="button" disabled={!copied} onClick={onNext}>
            {t("我已存好")}
          </button>
        </>
      ) : (
        // One picture and one link throughout, so the download it began is not cut off by drawing them again.
        <>
          <SheetSave person={person} recoveryKey={recoveryKey} tools={sheet} onSaved={() => setKept(true)} primary={!kept} t={t} />
          {kept ? (
            <button className="btn primary" type="button" onClick={onNext}>
              {t("我已存好")}
            </button>
          ) : (
            <button className="btn link" type="button" onClick={onNext}>
              {t("我已长按保存")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
