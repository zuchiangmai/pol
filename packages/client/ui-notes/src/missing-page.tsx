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
        title={t("Address from the old version")}
        backLabel={backLabel}
        back={back}
        renderFactorySlot={renderFactorySlot}
        actions={
          <button type="button" className="btn primary" onClick={() => go("/")}>
            {words.os("Back to Home")}
          </button>
        }
      >
        <p className="ms-desc">
          {t(
            "This address is from the old version (V0.2). The new version can’t read what old invite links, city addresses and proof pages contain.",
          )}
        </p>
        <p className="ms-desc muted">
          {t(
            "Your identity and records from the old version are still on your own device. Open the home page on that device and follow the steps to upgrade. For an invite, ask your inviter for a new one.",
          )}
        </p>
      </MissingStage>
    );
  }
  const hasPrev = from !== undefined && from !== "/";
  return (
    <MissingStage
      path={path}
      title={t("Page Not Found")}
      backLabel={backLabel}
      back={back}
      renderFactorySlot={renderFactorySlot}
      actions={
        hasPrev ? (
          <>
            <button type="button" className="btn primary" onClick={back}>
              {t("Go Back")}
            </button>
            <button type="button" className="btn" onClick={() => go("/")}>
              {words.os("Back to Home")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn primary" onClick={() => go("/")}>
              {words.os("Back to Home")}
            </button>
            <button type="button" className="btn" onClick={() => go("/workshop")}>
              {words.os("Go to Workshop")}
            </button>
          </>
        )
      }
    >
      <p className="ms-desc muted">{t("The address may be mistyped, or this page was removed.")}</p>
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
      title={title || words.os("This app isn’t installed.")}
      backLabel={backLabel}
      back={back}
      renderFactorySlot={renderFactorySlot}
      actions={
        <>
          <button type="button" className="btn primary" onClick={() => go(`/workshop/app/${targetId}`)}>
            {words.os("Go to Workshop")}
          </button>
          <button type="button" className="btn" onClick={() => go("/")}>
            {words.os("Back to Home")}
          </button>
        </>
      }
    >
      {title ? <p className="ms-desc muted">{words.os("This app isn’t installed.")}</p> : null}
    </MissingStage>
  );
}
