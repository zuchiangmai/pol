// The page for an address that leads nowhere yet (the layout's shell.missing,
// drawn when no page answers an address): one nothing answers to, one that
// carried what only V0.2 could read, and an uninstalled app when the workshop
// is not loaded.
//
// While a city default app may still arrive on its own, its page skeleton
// stands under the app's bar; once a screen settles on a missing, retired, or
// uninstalled state, it draws as a single borderless focal point on the canvas
// with no pseudo-app top bar and clear next-step actions.
//
// Every component here is given props and nothing else: where the page is
// (usePanelInfo), the wait, the layout's way back and `go`, and the words.

import { appId } from "@pol/contract/market";
import { SHIPPED_APPS } from "@pol/contract/routes";
import { v02AppTitle as appTitle, backTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type { ReactNode } from "react";
import type { MissingProps } from "./face.ts";
import "@pol/ui-kit/kiln.css";
import "./missing.css";

export function MissingPage(props: MissingProps): ReactNode {
  const { usePanelInfo, back, go, words, t } = props;
  const missing = usePanelInfo((info) => info.missing);
  const path = usePanelInfo((info) => info.path);
  const from = usePanelInfo((info) => info.from);
  const backLabel = usePanelInfo((info) => backTitle(info));
  const bar = (title: string): ReactNode => (
    <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: backLabel, go: back }} />
  );
  if (missing?.kind === "app") {
    return <AppComing {...props} path={path} name={missing.name} rawTitle={missing.title} id={missing.id} bar={bar} />;
  }
  if (missing?.kind === "gone") {
    // deploy/zuchiangmai.com/v02-gone.html says the same.
    return (
      <MissingStage
        path={path}
        title={t("旧版的地址")}
        actions={
          <button type="button" className="btn primary" onClick={() => go("/")}>
            {words.os("返回桌面")}
          </button>
        }
      >
        <p className="ms-desc">{t("这个地址是城邦旧版（V0.2）的。旧版的邀请链接、城的地址、证明页这类链接，里面带的东西新版读不了。")}</p>
        <p className="ms-desc muted">
          {t("你在旧版里的身份和记录还在你自己的设备上：用原来那台设备打开首页，按提示升级就能接着用。邀请请向邀请你的人重新要一条。")}
        </p>
      </MissingStage>
    );
  }
  const hasPrev = from !== undefined && from !== "/";
  return (
    <MissingStage
      path={path}
      title={t("找不到这个页面")}
      actions={
        hasPrev ? (
          <>
            <button type="button" className="btn primary" onClick={back}>
              {t("返回上一页")}
            </button>
            <button type="button" className="btn" onClick={() => go("/")}>
              {words.os("返回桌面")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn primary" onClick={() => go("/")}>
              {words.os("返回桌面")}
            </button>
            <button type="button" className="btn" onClick={() => go("/workshop")}>
              {words.os("前往工坊")}
            </button>
          </>
        )
      }
    >
      <p className="ms-desc muted">{t("地址可能输入有误，或该页面已移除。")}</p>
    </MissingStage>
  );
}

type Bar = (title: string) => ReactNode;

interface StageProps {
  readonly path?: string | undefined;
  readonly title: string;
  readonly children?: ReactNode;
  readonly actions: ReactNode;
}

function MissingStage({ path, title, children, actions }: StageProps): ReactNode {
  return (
    <div className="v2page ms-page">
      <div className="body ms-stage">
        <div className="ms-content">
          {path ? <code className="ms-path">{path}</code> : null}
          <h1 className="ms-title">{title}</h1>
          {children}
          <div className="ms-acts acts">{actions}</div>
        </div>
      </div>
    </div>
  );
}

/** An uninstalled app's address without the workshop row: skeleton while a city default may still arrive, else a single-focus prompt. */
function AppComing({
  useAppWait,
  go,
  words,
  path,
  name,
  rawTitle,
  id,
  bar,
}: MissingProps & {
  readonly path: string;
  readonly name: string;
  readonly rawTitle: string;
  readonly id?: string | undefined;
  readonly bar: Bar;
}): ReactNode {
  const key = name || id || "";
  // Until the wait has caught up with this address (the same moment), and while the app is here or may come, it is opening.
  const opening = useAppWait((w) => w.name !== key || w.installed || (w.coming && !w.waited));
  const targetId = id ?? appId("pol", name);
  const title = name ? (SHIPPED_APPS.has(name) ? appTitle(name) : rawTitle || name) : "";
  if (opening) {
    return (
      <ShellPage bar={bar(title)}>
        <PageSkeleton {...(title === "" ? {} : { label: title })} />
      </ShellPage>
    );
  }
  return (
    <MissingStage
      path={path}
      title={title || words.os("未安装此应用")}
      actions={
        <>
          <button type="button" className="btn primary" onClick={() => go(`/workshop/app/${targetId}`)}>
            {words.os("前往工坊")}
          </button>
          <button type="button" className="btn" onClick={() => go("/")}>
            {words.os("返回桌面")}
          </button>
        </>
      }
    >
      {title ? <p className="ms-desc muted">{words.os("未安装此应用")}</p> : null}
    </MissingStage>
  );
}
