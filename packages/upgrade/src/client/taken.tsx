import type { ReactNode } from "react";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

interface TakenScreenProps {
  readonly name: string;
  readonly go: (address: string) => void;
  readonly words: UpgradeWords;
}

export function TakenScreen({ name, go, words }: TakenScreenProps): ReactNode {
  const { upgrade: t, id: tId, kernel: tKernel } = words;
  return (
    <>
      <h2 {...enter(0)}>{t("This identity is already upgraded.")}</h2>
      <p {...enter(1, "upg-line")}>
        {t("The old version’s identity “{name}” was upgraded to the new version on another device. Sign in to the new identity.", { name })}
      </p>
      <div className="id-choices">
        <button type="button" {...enter(2, "id-choice net")} onClick={() => go("/receive/scan")}>
          <b>{tId("I have a device that's signed in")}</b>
          <span>{tId("Scan a QR code with a device that's signed in to sign in quickly")}</span>
        </button>
        <button type="button" {...enter(3, "id-choice")} onClick={() => go("/recover")}>
          <b>{tId("I don't have a device that's signed in")}</b>
          <span>{tKernel("Sign In with Recovery Key")}</span>
        </button>
      </div>
    </>
  );
}
