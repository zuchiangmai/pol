// The page for an address that leads nowhere yet (the layout's shell.missing,
// drawn when no page answers an address): one nothing answers to, one that
// carried what only V0.2 could read, and one of V0.2's apps that is not on
// this device. Each says so in a line and gives a way on; none falls back to
// the desktop in silence.
//
// For an old app's address the page says it is opening while the app may
// still come by itself, and that it is not installed, with the way to its
// card in the workshop, once it will not (V0.2's 未安装此应用, 前往工坊).
// When it was waited for and whether it came are the wait's (missing.ts,
// useAppWait); once it is here, the layout draws the app in this page's place.
//
// Every component here is given props and nothing else: where the page is
// (usePanelInfo), the wait, the layout's way back and `go`, and the words.

import { appId } from "@pol/contract/market";
import { v02AppTitle as appTitle, backTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import { EmptyState, PageSkeleton } from "@pol/ui-kit/page-state";
import type { ReactNode } from "react";
import type { MissingProps } from "./face.ts";
import "@pol/ui-kit/kiln.css";

export function MissingPage(props: MissingProps): ReactNode {
  const { usePanelInfo, back, go, words, t } = props;
  const missing = usePanelInfo((info) => info.missing);
  const path = usePanelInfo((info) => info.path);
  const backLabel = usePanelInfo((info) => backTitle(info));
  /** The bar, with the page's name. */
  const bar = (title: string): ReactNode => (
    <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: backLabel, go: back }} />
  );
  const home = (
    <button type="button" className="btn primary" onClick={() => go("/")}>
      {words.os("返回桌面")}
    </button>
  );
  if (missing?.kind === "app") return <AppComing {...props} name={missing.name} id={missing.id} bar={bar} />;
  if (missing?.kind === "gone") {
    // deploy/zuchiangmai.com/v02-gone.html says the same.
    return (
      <ShellPage bar={bar(t("旧版的地址"))}>
        <EmptyState
          title={t("这个地址是城邦旧版（V0.2）的。旧版的邀请链接、城的地址、证明页这类链接，里面带的东西新版读不了。")}
          description={
            <p>
              {t("你在旧版里的身份和记录还在你自己的设备上：用原来那台设备打开首页，按提示升级就能接着用。邀请请向邀请你的人重新要一条。")}
            </p>
          }
          action={home}
        />
      </ShellPage>
    );
  }
  return (
    <ShellPage bar={bar(t("找不到这一页"))}>
      <EmptyState title={t("这里没有「{path}」这一页。", { path })} action={home} />
    </ShellPage>
  );
}

type Bar = (title: string) => ReactNode;

/** One of V0.2's apps at its old address, not on this device: skeleton while it may still come, else centered missing card. */
function AppComing({
  useAppWait,
  go,
  words,
  name,
  id,
  bar,
}: MissingProps & { readonly name: string; readonly id?: string | undefined; readonly bar: Bar }): ReactNode {
  const key = name || id || "";
  // Until the wait has caught up with this address (the same moment), and while the app is here or may come, it is opening.
  const opening = useAppWait((w) => w.name !== key || w.installed || (w.coming && !w.waited));
  const targetId = id ?? appId("pol", name);
  const title = name ? appTitle(name) : "";
  return (
    <ShellPage bar={bar(title)}>
      {opening ? (
        <PageSkeleton {...(title === "" ? {} : { label: title })} />
      ) : (
        <EmptyState
          title={words.os("未安装此应用")}
          action={
            <button type="button" className="btn primary" onClick={() => go(`/workshop/app/${targetId}`)}>
              {words.os("前往工坊")}
            </button>
          }
        />
      )}
    </ShellPage>
  );
}
