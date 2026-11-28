/* 花园的页面（/garden…）：按地址分。
   - /garden：三列预加载展厅（hall.tsx），看到所有人已发布的真实个人网页。
   - /garden/edit、/garden/p/<页面>：极简信纸编辑器（editor.tsx）。
   - /garden/upload：独立静态网页上传工作台（upload.tsx，支持 HTML / 文件夹 / .zip）。
   - 兼容旧路径 /garden/write、/garden/choose，直接进入编辑器。
   无居民门禁，无前置二选一，无强制引导遮罩。 */

import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Editor } from "./editor.tsx";
import { type Answer, type Ask, type Env, type GardenProps, type SheetAsk, useGardenUi } from "./face.ts";
import { Hall } from "./hall.tsx";
import { pageOf } from "./lib/blocks.ts";
import { Sheets } from "./sheets.tsx";
import { Upload } from "./upload.tsx";
import "@pol/ui-kit/kiln.css";
import "./read.css";
import "./themes.css";
import "./garden.css";

export function GardenPage(props: GardenProps): ReactNode {
  const { sub, t, go, toast, useApps, useDraft, useGarden, useCity, useFile, useKeyboard, leaveStroll, renderFactorySlot } = props;
  const face = props;
  const draft = useDraft((d) => d);
  const g = useGarden((x) => x);
  const city = useCity((c) => c);
  const appTitle = useApps((apps) => apps.find((a) => a.name === "garden")?.title ?? t("花园", { $ctx: "应用名：花园，一个人的网站" }));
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

  // Returning to /garden resets exhibition strolling state without clobbering clicks into /@name.
  useEffect(() => {
    if (!sub) leaveStroll();
  }, [sub, leaveStroll]);

  // A new site starts with these words in the person's language; the model keeps only their source words.
  useEffect(() => {
    void face.templateWords({
      doing: t("最近在做", { $ctx: "名片：这个人最近在做的事" }),
      about: t("关于", { $note: "新网站里第二页的标题" }),
    });
  }, [face.templateWords, t]);

  const closed = city.closed !== undefined;
  const env: Env = {
    face,
    g,
    draft,
    appTitle,
    ui,
    uiActions,
    city: { did: city.did, name: city.name },
    closed,
    t,
    go,
    toast,
    ask,
    useFile,
    useKeyboard,
    renderFactorySlot,
  };

  const openCard = (mode: "publish" | "share" | "static" = "publish"): void => {
    // The calling card publishes and takes a name, both written to the city: not in a closed one.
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
  if (a === "upload") return <Upload env={env} openCard={openCard} />;
  const pageId = a === "p" && pageOf(d, b) ? b : d.root;
  return <Editor env={env} pageId={pageId} openCard={openCard} />;
}
