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
type Step = "save" | "check";

export function KeyPage(props: KeyProps): ReactNode {
  const { useReady, useJoining, useUpgraded, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const ready = useReady((r) => r);
  const joiningHook = useJoining((j) => j);
  const upgradedHook = useUpgraded((u) => u);
  const fromNew = usePanelInfo((info) => info.from?.split(/[?#]/)[0] === "/new" || new URLSearchParams(info.search).get("join") === "1");
  const fromUpgrade = usePanelInfo((info) => info.from === "/upgrade");
  const joining = joiningHook || fromNew;
  const upgraded = upgradedHook || fromUpgrade;
  const move = usePanelInfo((info) => info.move);
  const [stepState, setStepState] = useState<{ readonly move: number; readonly step: Step }>({ move, step: "save" });
  const step = stepState.move === move ? stepState.step : "save";
  const setStep = (next: Step): void => setStepState({ move, step: next });
  const onStepBack = step === "check" ? () => setStep("save") : undefined;
  return (
    <IdentityPage
      title={joining ? t("注册") : words.kernel("恢复密钥")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      {ready ? <Flow key={move} {...props} joining={joining} upgraded={upgraded} step={step} setStep={setStep} /> : null}
    </IdentityPage>
  );
}

function Flow(
  props: KeyProps & { readonly joining: boolean; readonly upgraded: boolean; readonly step: Step; readonly setStep: (next: Step) => void },
): ReactNode {
  const { recoveryKey, done, toast, usePerson, joining, upgraded, step, setStep, words, t } = props;
  const [way, setWay] = useState<Way>("manager");
  /** 注册's parts at the top, while this page is the third of them. */
  const head = (part: number): ReactNode => (joining ? <Stages at="key" part={part} names={stageNames(t)} label={t("注册进度")} /> : null);
  const person = usePerson((p) => p);
  const key = recoveryKey();
  if (!person) return null;
  if (key === undefined) {
    return (
      <div className="id-stack kp">
        {head(0.45)}
        <h2>{upgraded ? t("你的新恢复密钥") : words.kernel("恢复密钥")}</h2>
        <p className="muted">{t("换设备或设备丢失时，只有它能找回你的账号。")}</p>
        <button className="btn primary" type="button" onClick={done}>
          {t("继续")}
        </button>
      </div>
    );
  }
  if (step === "check")
    return (
      <div className="id-stack kp">
        {head(0.85)}
        <h2>{t("确认存好了")}</h2>
        <p className="muted">{t("从你刚才存的地方取回来。")}</p>
        <Prove
          {...props}
          person={person}
          way={way}
          onWay={setWay}
          tools={props.sheet}
          onProved={() => {
            toast(t("恢复密钥已确认"));
            done();
          }}
        >
          <button className="btn link" type="button" onClick={() => setStep("save")}>
            {t("回去再存一次")}
          </button>
        </Prove>
      </div>
    );
  return (
    <Save
      {...props}
      head={head(0.45)}
      upgraded={upgraded}
      person={person}
      keyText={key}
      way={way}
      onWay={setWay}
      onNext={() => setStep("check")}
    />
  );
}

function Save({
  head,
  upgraded,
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
  readonly upgraded: boolean;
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
      <h2>{upgraded ? t("你的新恢复密钥") : t("保存恢复密钥")}</h2>
      <p className="muted">{t("换设备或设备丢失时，只有它能找回你的账号。请妥善保存，切勿发给任何人。")}</p>
      {upgraded ? (
        <div className="id-note">
          <b>{t("原来的恢复密钥不再使用")}</b>
          <p>{t("上一个版本的密钥以后不要再用。换设备或设备丢失时，请用这把新的恢复密钥找回身份。")}</p>
        </div>
      ) : null}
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
