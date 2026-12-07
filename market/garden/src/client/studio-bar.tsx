import { PageBar } from "@pol/ui-kit/page-bar";
import type { ReactNode } from "react";
import type { Env } from "./store.ts";

const GARDEN_PICTURE = { app: { icon: "p-garden", color: "green" } } as const;

export function StudioBar({
  env,
  subTitle,
  backHref = "/garden",
  leftExtra,
  right,
}: {
  readonly env: Env;
  readonly subTitle?: string;
  readonly backHref?: string;
  readonly leftExtra?: ReactNode;
  readonly right: ReactNode;
}): ReactNode {
  const { t, go, appTitle } = env;

  const barActions = (
    <>
      {leftExtra}
      {right}
    </>
  );

  const plain = (
    <PageBar
      title={subTitle ?? appTitle}
      picture={null}
      back={{ label: t("Back"), go: () => (env.up ? env.up(backHref) : go(backHref)) }}
      actions={barActions}
    />
  );
  const bar =
    (env.renderFactorySlot
      ? env.renderFactorySlot(
          "city.bar",
          {
            title: appTitle,
            ...(subTitle ? { subTitle } : {}),
            picture: GARDEN_PICTURE,
            goBack: backHref,
            actions: barActions,
          },
          { fallback: plain },
        )
      : null) ?? plain;
  const line = env.renderFactorySlot ? env.renderFactorySlot("city.line", {}) : null;

  return (
    <>
      {bar}
      {line}
    </>
  );
}
