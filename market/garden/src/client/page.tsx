import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Editor } from "./editor.tsx";
import { Hall } from "./hall.tsx";
import { pageOf } from "./lib/blocks.ts";
import { Sheets } from "./sheets.tsx";
import { type Answer, type Ask, type Env, type GardenProps, type SheetAsk, useGardenUi } from "./store.ts";
import { Studio } from "./studio.tsx";
import { StudioBar } from "./studio-bar.tsx";
import "@pol/ui-kit/kiln.css";
import "./read.css";
import "./themes.css";
import "./garden.css";

export function GardenPage(props: GardenProps): ReactNode {
  const { sub, t, go, toast, useApps, useDraft, useStudio, useGarden, useCity, useFile, useKeyboard, renderFactorySlot } = props;
  const face = props;
  const draft = useDraft((d) => d);
  const studio = useStudio((s) => s);
  const g = useGarden((x) => x);
  const city = useCity((c) => c);
  const assistantEnabled = useApps((apps) => apps.some((app) => app.name === "demos" && app.enabled));
  const appTitle = useApps(
    (apps) => apps.find((a) => a.name === "garden")?.title ?? t("Garden", { $ctx: "App name: Garden, a person's own website" }),
  );
  const { ui, uiActions } = useGardenUi(props.useStore, props.actions);
  const [open, setOpen] = useState<{ readonly ask: SheetAsk; readonly done: (answer: Answer) => void } | null>(null);
  const ask: Ask = useCallback(
    (sheet) =>
      new Promise<Answer>((resolve) => {
        let answered = false;
        const one = {
          ask: sheet,
          done: (answer: Answer): void => {
            if (answered) return;
            answered = true;
            setOpen((cur) => (cur === one ? null : cur));
            resolve(answer);
          },
        };
        setOpen(one);
      }),
    [],
  );

  useEffect(() => {
    void face.templateWords({
      doing: t("Working on", { $ctx: "Profile card: what this person has been working on lately" }),
      about: t("About", { $note: "title of the second page in a new site" }),
    });
  }, [face.templateWords, t]);

  const closed = city.closed !== undefined;
  const env: Env = {
    face,
    g,
    draft,
    studio,
    appTitle,
    canEditInAssistant: !closed && g.me !== "" && city.roles.includes("coordinator") && assistantEnabled,
    ui,
    uiActions,
    city: { did: city.did, name: city.name },
    closed,
    t,
    go,
    ...(props.up ? { up: props.up } : {}),
    toast,
    ask,
    useFile,
    useKeyboard,
    renderFactorySlot,
  };

  const openCard = (mode: "publish" | "share" | "static" = "publish"): void => {
    if (g.busy || closed) return;
    void ask({ kind: "card", mode });
  };

  return (
    <>
      <View env={env} sub={sub} openCard={openCard} />
      <Sheets open={open} env={env} />
    </>
  );
}

function View({
  env,
  sub,
  openCard,
}: {
  readonly env: Env;
  readonly sub: string;
  readonly openCard: (mode?: "publish" | "share" | "static") => void;
}): ReactNode {
  const { draft: d } = env;
  const [a = "", b = ""] = (sub || "").split("/");
  if (!a) return <Hall env={env} />;
  if ((a === "studio" || a === "upload") && (env.g.read || env.studio.rev > 0)) {
    return <Studio env={env} openCard={openCard} defaultStyleTab={a === "upload"} />;
  }
  if (!env.g.read && (a === "studio" || a === "upload" || d.rev === 0)) {
    return (
      <div className="frame dr-studio">
        <StudioBar env={env} right={null} />
        <div className="dr-read">
          <SectionSkeleton variant="reader" label={env.appTitle} />
        </div>
      </div>
    );
  }
  const pageId = a === "p" && pageOf(d, b) ? b : d.root;
  return <Editor env={env} pageId={pageId} openCard={openCard} />;
}
