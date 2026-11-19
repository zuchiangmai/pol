/* 园地的操作引导：只读界面的位置，箭头和虚框跟着目标走；引导时整页变暗、别处点不了，走完或跳过才放开。不代替用户点击、不签记录。
   编辑器、上传的页面各一套，guide.get 给还没走的几套（「editor upload」），走完一套 finish 那一套 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("garden");
type Guide = { subscribe: (fn: () => void) => () => void; get: () => string; finish: (mode: string) => void };
type Step = { target: string; text: string };
const selector = (target: string) => `[data-garden-guide="${target}"]`;
const steps = (): Record<string, Step[]> => ({
  editor: [
    { target: "blocks", text: t("在这里写内容：名字、头像也是块，可以修改或删除；用加号添加文字、图片或其他块。") },
    { target: "forms", text: t("在这里切换编辑器和上传的页面；对外只展示最近发布的那一份。") },
    { target: "publish", text: t("编辑完成后点发布，确认后别人才能看到。") },
  ],
  upload: [
    { target: "ai-tool", text: t("尚未做好网页？可以让 AI 帮你做：先选择常用的 AI 工具；本机未安装的，选择网页版。") },
    { target: "ai-prompt", text: t("点「复制并打开」，提示词会带到工具里；也可以复制后粘贴到已有对话。再补充你的介绍和经历，做好后回到这里上传。") },
    { target: "upload", text: t("把一个 HTML 或整个网页文件夹拖到这里，也可以点按钮选择。") },
    { target: "warnings", text: t("选好文件后检查缺失的资源，提醒不会阻止你发布。") },
    { target: "preview", text: t("在这里检查页面效果；更新页面时重新上传一版。") },
    { target: "publish", text: t("预览满意后点发布，确认后签名并保留历史版本。") },
  ],
});

export function GardenGuide({ guide }: { guide: Guide }) {
  const pending = useSyncExternalStore(guide.subscribe, guide.get);
  const active = !!pending;
  const [mode, setMode] = useState("");
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 320, height: 0 });
  const target = useRef<Element | null>(null);
  const list = steps()[mode] || [];
  const step = list[index];
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept as V0.2 wrote it
  useEffect(() => {
    if (!active) {
      setMode("");
      setIndex(0);
      setRect(null);
      return;
    }
    const update = () => {
      const blocked = [...document.querySelectorAll(".sheet")].some((el) => !el.querySelector(selector("upload")));
      const found = blocked
        ? ""
        : document.querySelector(selector("upload"))
          ? "upload"
          : document.querySelector(selector("choice"))
            ? ""
            : document.querySelector(selector("blocks"))
              ? "editor"
              : "";
      const nextMode = pending.split(" ").includes(found) ? found : "";
      if (nextMode !== mode) {
        setMode(nextMode);
        setIndex(0);
        return;
      }
      const el = step ? document.querySelector(selector(step.target)) : null;
      /* 这一步的目标藏着（上传过以后不再给 AI 那一段）：跳到下一步 */
      if (el?.closest("[hidden]") && index < list.length - 1) {
        setIndex(index + 1);
        return;
      }
      const box = el?.getBoundingClientRect();
      if (el !== target.current) {
        target.current = el;
        if (box && (box.bottom < 0 || box.top > innerHeight)) el?.scrollIntoView({ block: "center", behavior: "instant" });
      }
      setRect((was) => {
        const next = box?.width && box.height ? box : null;
        return was?.x === next?.x && was?.y === next?.y && was?.width === next?.width && was?.height === next?.height ? was : next;
      });
    };
    update();
    /* ResizeObserver 不知道目标被别的内容挤动；帧循环只在引导打开时量位置，关闭即撤。 */
    let frame = 0;
    const track = () => {
      update();
      frame = requestAnimationFrame(track);
    };
    frame = requestAnimationFrame(track);
    return () => cancelAnimationFrame(frame);
  }, [pending, mode, step?.target]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept as V0.2 wrote it
  useEffect(() => {
    if (!active || !rect) return;
    /* 焦点留在提示纸里：底下的编辑器这时点不了，也不让它（或键盘）把焦点拿走 */
    const into = () => tip.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const back = (e: FocusEvent) => {
      if (tip.current && !tip.current.contains(e.target as Node)) into();
    };
    into();
    document.addEventListener("focusin", back);
    return () => document.removeEventListener("focusin", back);
  }, [active, mode, index, !!rect]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept as V0.2 wrote it
  useLayoutEffect(() => {
    if (!tip.current) return;
    const measure = () => {
      const box = tip.current?.getBoundingClientRect();
      if (box) setSize((was) => (was.width === box.width && was.height === box.height ? was : { width: box.width, height: box.height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tip.current);
    return () => observer.disconnect();
  }, [active, mode, index, !!rect]);
  if (!active || !step || !rect) return null;
  const width = Math.min(320, innerWidth - 24),
    gap = 28;
  const left = Math.max(12, Math.min(rect.left, innerWidth - width - 12));
  const candidates = [
    { left, top: rect.bottom + gap, below: true },
    { left, top: rect.top - size.height - gap, below: false },
    { left: rect.right + gap, top: Math.max(12, Math.min(rect.top, innerHeight - size.height - 12)), below: true },
    { left: rect.left - width - gap, top: Math.max(12, Math.min(rect.top, innerHeight - size.height - 12)), below: true },
  ];
  const position = candidates.find((p) => p.left >= 12 && p.left + width <= innerWidth - 12 && p.top >= 12 && p.top + size.height <= innerHeight - 12);
  /* 目标四周都放不下（手机、很大的目标）：钉在屏幕下边或上边，离目标远的那一边，不画箭头。提示纸总在遮罩上面，点得到 */
  const pinned = position ? null : { left: 12, top: rect.top + rect.height / 2 < innerHeight / 2 ? innerHeight - size.height - 12 : 12 };
  const at = position ?? (pinned as { left: number; top: number });
  const finish = () => guide.finish(mode);
  return createPortal(
    <>
      <div className="dr-guide-veil" aria-hidden="true" />
      <div
        className="dr-guide-ring"
        aria-hidden="true"
        style={{
          left: Math.max(0, rect.left - 4),
          top: Math.max(0, rect.top - 4),
          width: Math.min(rect.width + 8, innerWidth),
          height: Math.min(rect.height + 8, innerHeight),
        }}
      />
      <div
        ref={tip}
        className={`dr-guide-tip${pinned ? " pinned" : position?.below ? " below" : " above"}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("操作引导")}
        style={{
          left: at.left,
          top: Math.max(12, at.top),
          width: pinned ? innerWidth - 24 : width,
          visibility: size.height ? "visible" : "hidden",
          maxHeight: innerHeight - 24,
          overflowY: "auto",
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            finish();
          } else if (e.key === "Tab") {
            /* 焦点留在提示纸里：底下的页面这时点不了，也不让键盘走过去 */
            const buttons = [...e.currentTarget.querySelectorAll("button")];
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            e.preventDefault();
            buttons[(i + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
          }
        }}
      >
        <p role="status">{step.text}</p>
        <div className="links">
          <button type="button" className="link" onClick={finish}>
            {t("跳过")}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (index === list.length - 1) finish();
              else setIndex(index + 1);
            }}
          >
            {index === list.length - 1 ? t("完成") : t("下一步")}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
