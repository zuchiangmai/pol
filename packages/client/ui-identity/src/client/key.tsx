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
      title={joining ? t("Sign Up") : words.kernel("Recovery key")}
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
  const head = (part: number): ReactNode =>
    joining ? <Stages at="key" part={part} names={stageNames(t)} label={t("Sign-up progress")} /> : null;
  const person = usePerson((p) => p);
  const key = recoveryKey();
  if (!person) return null;
  if (key === undefined) {
    return (
      <div className="id-stack kp">
        {head(0.45)}
        <h2>{upgraded ? t("New recovery key") : words.kernel("Recovery key")}</h2>
        <p className="muted">{t("If you change or lose your device, only this key can recover your account.")}</p>
        <button className="btn primary" type="button" onClick={done}>
          {t("Continue")}
        </button>
      </div>
    );
  }
  if (step === "check")
    return (
      <div className="id-stack kp">
        {head(0.85)}
        <h2>{t("Confirm that you saved it")}</h2>
        <p className="muted">{t("Get it from where you just saved it.")}</p>
        <Prove
          {...props}
          person={person}
          way={way}
          onWay={setWay}
          tools={props.sheet}
          onProved={() => {
            toast(t("Recovery key confirmed"));
            done();
          }}
        >
          <button className="btn link" type="button" onClick={() => setStep("save")}>
            {t("Go Back and Save It Again")}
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
      <h2>{upgraded ? t("New recovery key") : t("Save Recovery Key")}</h2>
      <p className="muted">
        {t("If you change or lose your device, only this key can recover your account. Keep it safe, and never send it to anyone.")}
      </p>
      {upgraded ? (
        <div className="id-note">
          <b>{t("Your old recovery key is no longer used")}</b>
          <p>
            {t(
              "Don’t use the key from the previous version anymore. If you change or lose your device, use this new recovery key to get your identity back.",
            )}
          </p>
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
            {t("I’ve Saved It")}
          </button>
        </>
      ) : (
        <>
          <SheetSave person={person} recoveryKey={recoveryKey} tools={sheet} onSaved={() => setKept(true)} primary={!kept} t={t} />
          {kept ? (
            <button className="btn primary" type="button" onClick={onNext}>
              {t("I’ve Saved It")}
            </button>
          ) : (
            <button className="btn link" type="button" onClick={onNext}>
              {t("I’ve Saved It to Photos")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
