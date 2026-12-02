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
  const { usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const missing = usePanelInfo((info) => info.missing);
  const path = usePanelInfo((info) => info.path);
  const from = usePanelInfo((info) => info.from);
  const backLabel = usePanelInfo((info) => backTitle(info));
  if (missing?.kind === "app") {
    return <AppComing {...props} path={path} name={missing.name} rawTitle={missing.title} id={missing.id} />;
  }
  if (missing?.kind === "gone") {
    return (
      <MissingStage
        path={path}
        title={t("旧版的地址")}
        backLabel={backLabel}
        back={back}
        renderFactorySlot={renderFactorySlot}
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
      backLabel={backLabel}
      back={back}
      renderFactorySlot={renderFactorySlot}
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

interface StageProps {
  readonly path?: string | undefined;
  readonly title: string;
  readonly backLabel: string;
  readonly back: () => void;
  readonly renderFactorySlot: MissingProps["renderFactorySlot"];
  readonly children?: ReactNode;
  readonly actions: ReactNode;
}

function MissingStage({ path, title, backLabel, back, renderFactorySlot, children, actions }: StageProps): ReactNode {
  const plain = (
    <PageBar title={title} picture={<Picture art="tholos" title={title} />} named={false} back={{ label: backLabel, go: back }} />
  );
  return (
    <ShellPage
      bar={renderFactorySlot("city.bar", { title, picture: { art: "tholos" }, named: false, goBack: true }, { fallback: plain }) ?? plain}
      line={renderFactorySlot("city.line", {})}
    >
      <div className="ms-stage">
        <div className="ms-content">
          {path ? <code className="ms-path">{path}</code> : null}
          <h1 className="ms-title">{title}</h1>
          {children}
          <div className="ms-acts acts">{actions}</div>
        </div>
      </div>
    </ShellPage>
  );
}

function AppComing({
  useAppWait,
  usePanelInfo,
  renderFactorySlot,
  back,
  go,
  words,
  path,
  name,
  rawTitle,
  id,
}: MissingProps & {
  readonly path: string;
  readonly name: string;
  readonly rawTitle: string;
  readonly id?: string | undefined;
}): ReactNode {
  const key = name || id || "";
  const opening = useAppWait((w) => w.name !== key || w.installed || (w.coming && !w.waited));
  const backLabel = usePanelInfo((info) => backTitle(info));
  const targetId = id ?? appId("pol", name);
  const title = name ? (SHIPPED_APPS.has(name) ? appTitle(name) : rawTitle || name) : "";
  if (opening) {
    const plain = <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: backLabel, go: back }} />;
    return (
      <ShellPage
        bar={renderFactorySlot("city.bar", { title, picture: { art: "tholos" }, goBack: true }, { fallback: plain }) ?? plain}
        line={renderFactorySlot("city.line", {})}
      >
        <PageSkeleton {...(title === "" ? {} : { label: title })} />
      </ShellPage>
    );
  }
  return (
    <MissingStage
      path={path}
      title={title || words.os("未安装此应用")}
      backLabel={backLabel}
      back={back}
      renderFactorySlot={renderFactorySlot}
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
