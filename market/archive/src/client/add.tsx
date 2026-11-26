/* 档案馆「添加素材」的纸（#489，spec #488「添加素材」）：一次放入多张图片、多份文件、一长串网址和文字，去处手动选。
   - 顶上「添加至」是必选的下拉：我能添加的活动和专题（模型的 dests）；从活动页、专题页点进来的已经选好。没选就按「添加」，下拉描红、写一句，不签任何记录。
   - 拖入、选择多个文件；粘贴或输入网址、文字（回车加入；粘贴带网址的直接加入）。怎么拆、去重、去跟踪参数在 lib/intake.ts。
   - 托盘：一句清点；图片一格一格；文件、链接、文字一行一条，标题能改；链接一放进来就取卡片（同时最多三条），取到前写「读取中」；
     去处里已有同一个网址的单独一组「档案馆已有」，换去处时重算；去处不收的文件那一行写原因，不算进件数。
   - 「分享者」对这一批生效（#515）：默认是我自己，可以挑去处那座城的居民，或者直接写一个名字（sharer.tsx）。
   - 「不公开」对这一批生效。「添加 N 件」逐件签名（界面插件的 add，再到模型的 addItem），过程中写「正在添加 3 / 19」，没成的列出来能重试；完成后「查看」「继续添加」。
   - AI 整理（#491）的三样（busy、tr、ask）有就画；链接一条一行，不叠（#497）；开关和整理放在 footer 那一格，拿得到托盘、能改托盘（Tray.update）。
   Esc、点关闭就丢掉托盘，不用确认。纸在手机宽度上整屏（archive.css 的 .aa-sheet） */

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { FileText, ImageIcon, Link as LinkIcon, Paperclip, Type, X } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ArcDest } from "../model.ts";
import type { T } from "./face.ts";
import {
  addable,
  addFiles,
  addPaste,
  type Card,
  type GroupKey,
  groups,
  type IntakeItem,
  refit,
  remove,
  retitle,
  siteOf,
  tally,
  type Verdict,
  verdict,
  withCard,
} from "./lib/intake.ts";
import { type Person, type Sharer, SharerPick } from "./sharer.tsx";

/* 一个去处（模型的 dests）：files 是收不收 PDF、PPTX */
export type Dest = ArcDest;
/* 纸要用到的那几样 */
export type AddApi = {
  /* 能添加的去处：从活动页、专题页点进来的那一个（keep）也在里面 */
  readonly dests: (keep: string) => readonly Dest[];
  /* 去处里已有的链接 */
  readonly have: (chanId: string) => readonly string[];
  readonly card: (url: string) => Promise<Card | null>;
  readonly addItem: (chanId: string, item: IntakeItem, priv: boolean, sharer: Sharer) => Promise<unknown>;
  /* 分享者：我是谁（默认的分享者）、挑得到谁（去处那座城的居民）、一位分享者叫什么 */
  readonly me: string;
  readonly people: (chanId: string) => readonly Person[];
  readonly sharerName: (s: Sharer) => string;
  /* 图片的预览：本机的地址，关掉纸时收回 */
  readonly preview: (f: File) => string;
  readonly unpreview: (url: string) => void;
};
/* 交给 footer 的托盘：现在的每一件（已经按去处算过 dup、skip）、不公开没有、去处，和改托盘的办法（fn 拿到现在的托盘，给回新的） */
export type Tray = {
  readonly items: IntakeItem[];
  readonly priv: boolean;
  readonly dest: string;
  readonly update: (fn: (items: IntakeItem[]) => IntakeItem[]) => void;
};
export type AddSheetProps = {
  readonly api: AddApi;
  /* 从活动页、专题页点进来的去处 */
  readonly dest?: string;
  /* 从活动公开页或活动管理页原地拉起：去处固定为当前活动，全部添加成功后直接收起纸并回到页面 */
  readonly locked?: boolean;
  readonly onClose: () => void;
  readonly onAdded?: (added: number) => void;
  /* 「查看」：去那一场、那个专题 */
  readonly onSee: (dest: string) => void;
  /* 托盘一开始就有的几件（测试里塞整理的结果用） */
  readonly initial?: IntakeItem[];
  /* 底边「不公开」后面多放的东西（#491 的「AI 整理」开关） */
  readonly footer?: (tray: Tray) => ReactNode;
  readonly t: T;
};
type Fail = { item: IntakeItem; err: string };
type Run = { done: number; total: number; added: number; failed: Fail[]; busy: boolean };

const CARDS_AT_ONCE = 3;
const ACCEPT = "image/*,.pdf,.pptx,.ppt,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/* 去处不收、格式不对的原因 */
const whyNot = (v: Verdict, d: Dest | null, t: T): string =>
  v === "dest"
    ? d?.kind === "event"
      ? t("此活动不可添加文件")
      : t("此专题不可添加文件")
    : v === "ppt"
      ? t("请先另存为 PPTX 或 PDF")
      : v === "format"
        ? t("仅支持图片、PDF 和 PPTX")
        : v === "size"
          ? t("文件过大，上限为 50 MB")
          : "";
/* 托盘里一组的小标题 */
const groupName = (k: GroupKey, t: T): string =>
  ({
    ask: t("需要处理", { $ctx: "添加素材：托盘里一组的标题" }),
    image: t("图片", { $ctx: "添加素材：托盘里一组的标题" }),
    file: t("文件", { $ctx: "添加素材：托盘里一组的标题" }),
    link: t("链接", { $ctx: "添加素材：托盘里一组的标题" }),
    text: t("文字", { $ctx: "添加素材：托盘里一组的标题" }),
    dup: t("档案馆已有", { $ctx: "添加素材：托盘里一组的标题" }),
  })[k];
/* 下拉里活动的那一行灰字：几月几号（按活动的时区） */
const dayOf = (at: number, tz?: string): string => {
  try {
    return fmt.dateTime(at, { month: "short", day: "numeric", ...(tz ? { timeZone: tz } : {}) });
  } catch {
    return fmt.dateTime(at, { month: "short", day: "numeric" });
  }
};
/* 文件那一行的灰字：格式和大小 */
const fileLine = (f?: File): string => {
  if (!f) return "";
  const ext = (f.name.match(/\.([^.]+)$/)?.[1] || "").toUpperCase();
  const size =
    f.size < 1048576
      ? `${fmt.number(Math.max(1, Math.round(f.size / 1024)))} KB`
      : `${fmt.number(f.size / 1048576, { maximumFractionDigits: 1 })} MB`;
  return [ext, size].filter(Boolean).join(" · ");
};

export function AddSheet({
  api,
  dest: preset = "",
  locked = false,
  onClose,
  onAdded,
  onSee,
  initial,
  footer,
  t,
}: AddSheetProps): ReactNode {
  const [dest, setDest] = useState(preset);
  const [warn, setWarn] = useState(false);
  const [raw, setRaw] = useState<IntakeItem[]>(() => initial ?? []);
  /* What is typed in the box and not yet taken into the tray; 「添加」 takes it too */
  const [draft, setDraft] = useState("");
  const [priv, setPriv] = useState(false);
  const [sharer, setSharer] = useState<Sharer>({ by: api.me });
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  /* 关掉时托盘里还有没添加的：先问一句（docs/agents/ui.md：取消、丢掉这类先确认）。
     就在纸的底边问，不再叠一张 src/ui/alert-dialog：那张纸和这张纸各带一份 Radix 的焦点陷阱，互相不认得，
     关的时候两边来回抢焦点，桌面上抛「调用栈溢出」（#494 审后的端到端测试抓到的） */
  const [quit, setQuit] = useState(false);
  const seq = useRef(0);
  const newId = useCallback(() => `t${seq.current++}`, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const destBox = useRef<HTMLButtonElement>(null);

  const options = useMemo(() => api.dests(preset), [api, preset]);
  const people = useMemo(() => api.people(dest), [api, dest]);
  const target = options.find((o) => o.id === dest) || null;
  /* 按去处算：哪些已有、哪些不收（没选去处时先不说去处不收） */
  const ctx = { files: target ? target.files : null, have: dest ? api.have(dest) : [] };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const items = refit(raw, ctx);
  const update = useCallback((fn: (xs: IntakeItem[]) => IntakeItem[]) => setRaw((xs) => fn(refit(xs, ctxRef.current))), []);

  /* 链接的卡片：放进来就取，同时最多三条；取到了换标题（人没改过的）、补网站名和预览图 */
  const asked = useRef(new Set<string>());
  const active = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    for (const i of raw) {
      if (active.current >= CARDS_AT_ONCE) break;
      if (i.kind !== "link" || !i.loading || !i.url || asked.current.has(i.id)) continue;
      asked.current.add(i.id);
      active.current++;
      const id = i.id;
      api
        .card(i.url)
        .catch(() => null)
        .then((card) => {
          active.current--;
          if (alive.current) update((xs) => withCard(xs, id, card));
        });
    }
  }, [raw, api, update]);
  /* 图片的预览是本机的地址：关掉纸时收回 */
  const previews = useRef<string[]>([]);
  const unpreviewRef = useRef(api.unpreview);
  unpreviewRef.current = api.unpreview;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const u of previews.current) unpreviewRef.current(u);
    };
  }, []);
  const preview = (f: File): string => {
    const u = api.preview(f);
    if (u) previews.current.push(u);
    return u;
  };

  const take = (text: string): void => {
    if (text.trim()) setRaw((xs) => addPaste(xs, text, newId));
  };
  const takeFiles = (files: FileList | File[] | null | undefined): void => {
    const list = Array.from(files || []);
    if (list.length) setRaw((xs) => addFiles(xs, list, newId, preview));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    take(e.currentTarget.value);
    setDraft("");
  };
  /* 粘贴：带文件的（截图）放进托盘；带网址的整段直接加入，不落在框里 */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = e.clipboardData?.files;
    if (files?.length) {
      e.preventDefault();
      takeFiles(files);
      return;
    }
    const text = e.clipboardData?.getData("text") || "";
    if (!/https?:\/\//i.test(text)) return;
    e.preventDefault();
    take(text);
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (run) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (run) return;
      e.preventDefault();
      setOver(false);
      if (e.dataTransfer.files.length) takeFiles(e.dataTransfer.files);
      else take(e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"));
    },
  };

  const drop1 = (id: string): void => {
    const it = raw.find((x) => x.id === id);
    if (it?.src?.startsWith("blob:")) api.unpreview(it.src);
    setRaw((xs) => remove(xs, id));
  };
  const commit =
    (id: string) =>
    (title: string): void =>
      setRaw((xs) => retitle(xs, id, title));

  /* 添加：逐件签名，过程中写到第几件；没成的列出来能重试（list 是重试的那几件） */
  const start = async (list?: IntakeItem[]): Promise<void> => {
    /* Text still in the box goes into the tray first, as Enter would put it, and is added with the rest */
    let tray = items;
    if (!list && draft.trim()) {
      const next = addPaste(raw, draft, newId);
      setRaw(next);
      setDraft("");
      tray = refit(next, ctx);
    }
    if (!dest) {
      setWarn(true);
      destBox.current?.focus();
      destBox.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const todo = list ?? addable(tray);
    if (!todo.length) return;
    const before = run?.added ?? 0;
    const failed: Fail[] = [];
    let added = 0;
    setRun({ done: 0, total: todo.length, added: before, failed, busy: true });
    for (let k = 0; k < todo.length; k++) {
      const item = todo[k] as IntakeItem;
      try {
        await api.addItem(dest, item, priv, sharer);
        added++;
      } catch (e) {
        failed.push({ item, err: errText(e) });
      }
      if (!alive.current) return;
      setRun({ done: k + 1, total: todo.length, added: before + added, failed: [...failed], busy: k + 1 < todo.length });
    }
    if (locked && !failed.length && added > 0) {
      onAdded?.(before + added);
    }
  };
  const again = (): void => {
    for (const u of previews.current) api.unpreview(u);
    previews.current = [];
    asked.current.clear();
    setRaw([]);
    setRun(null);
  };

  const c = tally(items);
  const busy = items.some((i) => i.busy);
  const kinds = [
    c.image ? t("{n} 张图片", { n: c.image }) : "",
    c.file ? t("{n} 份文件", { n: c.file }) : "",
    c.link ? t("{n} 个链接", { n: c.link }) : "",
    c.text ? t("{n} 条文字", { n: c.text }) : "",
  ].filter(Boolean);
  const notes = [
    c.dup ? t("{n} 条档案馆已有", { n: c.dup }) : "",
    busy ? t("整理中") : "",
    !busy && c.ask ? t("{n} 条需要填写标题", { n: c.ask }) : "",
  ].filter(Boolean);
  const empty = !raw.length;
  /* How many 「添加」 adds: the tray, and what the typed text would put into it */
  const typed = draft.trim()
    ? refit(
        addPaste(raw, draft, () => ""),
        ctx,
      )
    : null;
  const count = typed ? addable(typed).length : c.add;
  const done = !!run && !run.busy;

  /* 一行：缩略图或种类的记号、能改的标题、译的一句、灰字（网站名、格式大小、读取中、整理中、原因），右边移除 */
  const row = (it: IntakeItem, still = false): ReactNode => {
    const Icon = it.kind === "link" ? LinkIcon : it.kind === "file" ? FileText : it.kind === "text" ? Type : ImageIcon;
    const why = whyNot(verdict(it, ctx.files), target, t);
    const base =
      it.kind === "link"
        ? it.site || siteOf(it.url || "")
        : it.kind === "file"
          ? fileLine(it.file)
          : it.kind === "text"
            ? t("{n} 字", { n: (it.body || "").length })
            : "";
    const status = why || it.note || (it.loading ? t("读取中") : it.busy ? t("整理中") : "");
    const ask = !!it.ask && !it.edited && !it.dup;
    return (
      <div key={it.id} className={`aa-row${it.skip ? " skip" : ""}`} data-kind={it.kind}>
        <span className="aa-th">{it.src ? <img src={it.src} alt="" /> : <Icon aria-hidden />}</span>
        <div className="aa-main">
          {still ? (
            <div className="aa-ti still">{it.title}</div>
          ) : (
            <TitleBox value={it.title} ask={ask} max={it.kind === "link" ? 120 : 60} onCommit={commit(it.id)} t={t} />
          )}
          {it.tr ? <div className="aa-sub tr">{it.tr}</div> : null}
          <div className={`aa-sub${why || it.note ? " note" : ""}`}>{[base, status].filter(Boolean).join(" · ")}</div>
        </div>
        <Button variant="ghost" className="aa-x" aria-label={t("移除")} disabled={!!run} onClick={() => drop1(it.id)}>
          <X aria-hidden />
        </Button>
      </div>
    );
  };

  const tray = groups(items).map((g) => (
    <section key={g.key} className={`aa-grp g-${g.key}`} aria-label={groupName(g.key, t)}>
      <h3 className="aa-grp-h">
        {groupName(g.key, t)}
        <small>{g.key === "dup" ? t("{n} 件，不再添加", { n: g.items.length }) : fmt.number(g.items.length)}</small>
      </h3>
      {g.key === "image" ? (
        <div className="aa-pics">
          {g.items.map((it) => (
            <span key={it.id} className="aa-pic">
              {it.src ? <img src={it.src} alt={it.title} /> : <ImageIcon aria-hidden />}
              <Button variant="ghost" className="aa-x" aria-label={t("移除")} disabled={!!run} onClick={() => drop1(it.id)}>
                <X aria-hidden />
              </Button>
            </span>
          ))}
        </div>
      ) : g.key === "dup" ? (
        g.items.map((it) => row(it, true))
      ) : (
        g.items.map((it) => row(it))
      )}
    </section>
  ));

  /* 托盘里还有能添加、没添加的（放进来没添加、添加到一半）：关掉先问；空的、只剩档案馆已有和不收的、都添加完的直接关 */
  const left = done ? 0 : count;
  const close = (): void => (left ? setQuit(true) : onClose());
  const foot = done ? null : quit ? (
    <div className="aa-foot aa-quit" role="alertdialog" aria-labelledby="aa-quit-t" aria-describedby="aa-quit-d">
      <div className="aa-quit-m">
        <b id="aa-quit-t">{t("放弃这 {n} 件素材？", { n: left })}</b>
        <span id="aa-quit-d">{t("尚未添加，关闭后不保留")}</span>
      </div>
      <span className="aa-grow" />
      <Button autoFocus onClick={() => setQuit(false)}>
        {t("取消")}
      </Button>
      <Button variant="danger" onClick={onClose}>
        {t("放弃")}
      </Button>
    </div>
  ) : run ? (
    <div className="aa-foot">
      <span className="aa-prog" role="status">
        {t("正在添加 {done} / {total}", { done: run.done, total: run.total })}
      </span>
    </div>
  ) : (
    /* 「不公开」 is a switch, off by default: what is added is public unless it is on. It is there with an empty tray too,
       so it can be turned on before anything goes in, and AI 整理 then sends nothing */
    <div className="aa-foot">
      <span className="aa-opt" title={t("仅本人和协调者可见")}>
        <Switch id="aa-priv" checked={priv} onCheckedChange={setPriv} />
        <label htmlFor="aa-priv">{t("不公开")}</label>
      </span>
      {footer?.({ items, priv, dest, update })}
      <span className="aa-grow" />
      {empty && !count ? null : (
        <Button variant="primary" className="aa-go" disabled={!count} onClick={() => start()}>
          {t("添加 {n} 件", { n: count })}
        </Button>
      )}
    </div>
  );

  return (
    /* 托盘里有东西时，点纸外面不收：一碰就丢掉一整批太容易误触。Esc、关闭按钮先问一句再丢 */
    <Sheet
      open
      onOpenChange={(on) => (on ? null : close())}
      title={t("添加素材")}
      closeLabel={t("关闭")}
      className="aa-sheet"
      actions={foot}
      dismissOutside={!raw.length && !draft.trim()}
    >
      <div className={`aa-body${over ? " over" : ""}`} {...drop}>
        {locked && dest ? (
          <div className="aa-dest aa-locked" hidden={done}>
            <span className="aa-dest-l">{t("添加至")}</span>
            <strong className="aa-dest-name">{target?.title || t("未命名")}</strong>
          </div>
        ) : (
          <div className={`aa-dest${warn && !dest ? " need" : ""}`} hidden={done}>
            <span className="aa-dest-l" id="aa-dest-l">
              {t("添加至")}
            </span>
            <Select
              value={dest}
              onValueChange={(v) => {
                setDest(v);
                setWarn(false);
              }}
              disabled={!!run}
            >
              <SelectTrigger ref={destBox} className="aa-sel" aria-labelledby="aa-dest-l" aria-invalid={warn && !dest ? true : undefined}>
                <SelectValue placeholder={t("选择活动或专题")} />
              </SelectTrigger>
              <SelectContent>
                {options.map((o, i) => (
                  <Fragment key={o.id}>
                    {i && o.kind === "topic" && options[i - 1]?.kind === "event" ? <SelectSeparator /> : null}
                    <SelectItem
                      value={o.id}
                      hint={o.kind === "event" && o.start ? dayOf(o.start, o.tz) : t("专题", { $ctx: "种类：这一个是专题" })}
                    >
                      {o.title || t("未命名")}
                    </SelectItem>
                  </Fragment>
                ))}
              </SelectContent>
            </Select>
            {warn && !dest ? (
              <span className="aa-warn" role="alert">
                {t("请先选择活动或专题")}
              </span>
            ) : null}
          </div>
        )}
        <div className="aa-dest aa-who" hidden={done}>
          <span className="aa-dest-l">{t("分享者")}</span>
          <SharerPick
            value={sharer}
            name={api.sharerName(sharer)}
            people={people}
            onPick={setSharer}
            disabled={!!run}
            className="ui-select aa-sel"
            t={t}
          />
        </div>

        {done && run ? (
          <div className="aa-done">
            {run.added ? (
              <div className="aa-done-n" role="status">
                {t("已添加 {n} 件", { n: run.added })}
              </div>
            ) : null}
            {target ? <p className="aa-done-to">{target.title}</p> : null}
            {run.failed.length ? (
              <section className="aa-grp g-fail" aria-label={t("添加失败")}>
                <h3 className="aa-grp-h">
                  {t("添加失败")}
                  <small>{fmt.number(run.failed.length)}</small>
                </h3>
                {run.failed.map((f) => (
                  <div key={f.item.id} className="aa-row" data-kind={f.item.kind}>
                    <span className="aa-th">{f.item.src ? <img src={f.item.src} alt="" /> : <FileText aria-hidden />}</span>
                    <div className="aa-main">
                      <div className="aa-ti still">{f.item.title || f.item.url}</div>
                      <div className="aa-sub note">{f.err}</div>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            <div className="aa-done-a">
              {run.failed.length ? (
                <Button variant="primary" onClick={() => start(run.failed.map((f) => f.item))}>
                  {t("重试")}
                </Button>
              ) : null}
              {run.added ? (
                <Button variant={run.failed.length ? "secondary" : "primary"} onClick={() => onSee(dest)}>
                  {t("查看", { $ctx: "按钮：去看刚添加到的那一场活动或专题" })}
                </Button>
              ) : null}
              <Button onClick={again}>{t("继续添加")}</Button>
            </div>
          </div>
        ) : (
          <div className="aa-edit" inert={run ? true : undefined}>
            <div className={`aa-zone${empty ? " big" : ""}`}>
              {empty ? <div className="aa-zone-t">{t("拖入文件，或粘贴网址和文字")}</div> : null}
              <textarea
                ref={input}
                className="aa-in"
                rows={empty ? 3 : 1}
                placeholder={empty ? t("可一次粘贴多个网址") : t("继续粘贴网址或文字")}
                aria-label={t("粘贴网址或文字")}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKey}
                onPaste={onPaste}
              />
              <div className="aa-zone-a">
                <Button onClick={() => picker.current?.click()}>
                  <Paperclip aria-hidden />
                  {t("选择文件")}
                </Button>
              </div>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept={ACCEPT}
                onChange={(e) => {
                  takeFiles(e.currentTarget.files);
                  e.currentTarget.value = "";
                }}
              />
            </div>
            {empty ? null : (
              <div className="aa-dg">
                <b>{kinds.join(" · ")}</b>
                {notes.length ? <span>{notes.join(" · ")}</span> : null}
              </div>
            )}
            {tray}
          </div>
        )}
      </div>
    </Sheet>
  );
}

/* 能改的标题：一行起，字多了往下长，不截断；回车、点别处算改好（并进托盘时去掉两头的空白） */
function TitleBox({
  value,
  ask,
  max,
  onCommit,
  t,
}: {
  readonly value: string;
  readonly ask: boolean;
  readonly max: number;
  readonly onCommit: (v: string) => void;
  readonly t: T;
}): ReactNode {
  const [v, setV] = useState(value);
  const editing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing.current) setV(value);
  }, [value]);
  useLayoutEffect(() => {
    void v;
    const n = ref.current;
    if (!n?.scrollHeight) return;
    n.style.height = "auto";
    n.style.height = `${n.scrollHeight}px`;
  }, [v]);
  return (
    <textarea
      ref={ref}
      className={`aa-ti${ask ? " ask" : ""}`}
      rows={1}
      value={v}
      maxLength={max}
      aria-label={t("标题")}
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(e) => setV(e.target.value.replace(/\s*\n\s*/g, " "))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        editing.current = false;
        if (v !== value) onCommit(v);
      }}
    />
  );
}
