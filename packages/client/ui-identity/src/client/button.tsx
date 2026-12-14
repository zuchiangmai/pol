import type { FactoryProps } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { PersonAvatar } from "@pol/ui-kit/figures";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import type { Say } from "./page.tsx";
import "./button.css";

interface ButtonFace {
  readonly kernel: Say;
  readonly hall: Say;
  readonly bootedDid?: () => string | undefined;
  readonly login: () => void;
  readonly signup: () => void;
  readonly openMe: () => void;
}

declare module "@pol/ui" {
  interface ShellFactories {
    "identity.button": {
      scope: "root";
      props: { readonly avatarClass?: string; readonly size?: number };
      inject: ButtonFace;
      locale: "pol-shell";
    };
  }
}

export function IdentityButton({
  useMe,
  useAvatar,
  useFile,
  avatarClass = "me-btn",
  size = 44,
  bootedDid,
  login,
  signup,
  openMe,
  kernel,
  hall,
  t,
}: FactoryProps<"identity.button">): ReactNode {
  const me = useMe((value) => value.did);
  const shownDid = me ?? bootedDid?.();
  const avatar = useAvatar(shownDid ?? "", (value) => value);
  if (shownDid !== undefined) {
    return (
      <button className={avatarClass} title={hall("Identity")} aria-label={hall("Identity")} type="button" onClick={openMe}>
        <PersonAvatar did={shownDid} avatar={avatar} useFile={useFile} size={size} />
      </button>
    );
  }
  return (
    <>
      <Button className="login-btn" onClick={login}>
        {kernel("Sign In")}
      </Button>
      <Button variant="primary" className="signup-btn" onClick={signup}>
        {t("Sign Up")}
      </Button>
    </>
  );
}

export const name = "ui-identity-button";
export const inject = ["slots", "locale", "uiIdentity"];

export function apply(ctx: Context): void {
  const identity = ctx.uiIdentity;
  const face: ButtonFace = {
    kernel: ctx.locale.bind("kernel") as Say,
    hall: ctx.locale.bind("hall") as Say,
    bootedDid: () => identity.bootedDid(),
    login: () => identity.login(),
    signup: () => identity.signup(),
    openMe: () => identity.openMe(),
  };
  ctx.slots.registerFactory({ name: "identity.button", scope: "root", locale: "pol-shell", inject: () => face }, IdentityButton);
}
