/* 花园的页面（/garden…）：按地址分。
   - /garden：打开自己的花园。发布过的看对外展示的那一版（mine.tsx）；没发布、动过草稿的进编辑器；都没有的先挑用编辑器还是上传网页。
   - /garden/edit、/garden/p/<页面>：编辑器（editor.tsx）。
   - /garden/upload：上传网页那一份（upload.tsx）。/garden/choose 挑一份，/garden/write 去编辑器。
   还不是这座城的居民的，先给一张纸去护照入住。新网站模板的几个字按看的人的语言交给模型（templateWords）。
   纸的开关是这一页的状态（sheets.tsx）：要一张纸的地方经 ask 打开，纸关上时交回它的回答。 */
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Editor } from "./editor.tsx";
import type { Answer, Ask, Env, GardenProps, SheetAsk } from "./face.ts";
import { pageOf } from "./lib/blocks.ts";
import { Choose, Person, StartEditing, viewOf } from "./mine.tsx";
import { Gate, noHost, Sheets } from "./sheets.tsx";
import { Upload } from "./upload.tsx";
import "@pol/ui-kit/kiln.css";
import "./read.css";
import "./themes.css";
import "./garden.css";

export function GardenPage(props: GardenProps): ReactNode {
  const { sub, t, go, toast, useDraft, useGarden, useCity, useFile, useKeyboard, arrive } = props;
  const face = props;
  const draft = useDraft((d) => d);
  const g = useGarden((x) => x);
  const city = useCity((c) => c);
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
  useEffect(() => arrive(), [arrive]);
  // A new site starts with these words in the person's language; the model keeps only their source words.
  useEffect(() => {
    void face.templateWords({
      doing: t("最近在做", { $ctx: "名片：这个人最近在做的事" }),
      about: t("关于", { $note: "新网站里第二页的标题" }),
    });
  }, [face.templateWords, t]);
  const env: Env = { face, g, draft, city: { did: city.did, name: city.name }, t, go, toast, ask, useFile, useKeyboard };
  if (!g.hosted) return <Gate city={env.city} t={t} go={go} />;
  const confirmPublish = (): void => {
    if (g.busy) return;
    if (!g.hosted) {
      toast(noHost(env), true);
      return;
    }
    void ask({ kind: "publish" });
  };
  const more = (pageId: string | null, form: "garden" | "static"): void => void ask({ kind: "more", pageId: pageId ?? "", form });
  const share = (): void => {
    const s = g.shown;
    if (!s.kind || s.off) {
      more(null, "garden");
      return;
    }
    void ask({ kind: "share" });
  };
  return (
    <>
      <View env={env} sub={sub} share={share} more={more} confirmPublish={confirmPublish} />
      <Sheets open={open} env={env} />
    </>
  );
}

function View({
  env,
  sub,
  share,
  more,
  confirmPublish,
}: {
  readonly env: Env;
  readonly sub: string;
  readonly share: () => void;
  readonly more: (pageId: string | null, form: "garden" | "static") => void;
  readonly confirmPublish: () => void;
}): ReactNode {
  const { g, draft: d, t } = env;
  const [a = "", b = ""] = (sub || "").split("/");
  if (a === "choose") return <Choose env={env} />;
  if (a === "write") return <StartEditing env={env} />;
  if (a === "upload" && g.read) return <Upload env={env} share={share} more={more} />;
  if (!a || a === "upload") {
    /* 本机草稿不能证明线上没有发布：先等这台设备读完记录 */
    if (!g.read)
      return (
        <div role="status" className="empty">
          <p>{t("打开中…")}</p>
        </div>
      );
    const mine = viewOf(env, g.me);
    if (mine.plots.get("") || mine.hidden) return <Person env={env} />;
    if (!d.rev) return <Choose env={env} />;
  }
  const pageId = a === "p" && pageOf(d, b) ? b : d.root;
  return <Editor env={env} pageId={pageId} share={share} more={more} confirmPublish={confirmPublish} />;
}
