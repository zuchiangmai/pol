import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Qr } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import { Copy, Sparkles, Upload } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  POAP_ABOUT_MAX,
  POAP_PROMPT_MAX,
  POAP_SECRET_MAX,
  POAP_TITLE_MAX,
  type PoapDrop,
  type PoapFrame,
  type PoapImage,
  type PoapMode,
  type PoapModel,
  type PoapPictureInput,
  type PoapSnap,
} from "../model.ts";
import { Keepsake, poapHue, stampDate } from "./keepsake.tsx";
import "./poap.css";
import type { PoapStoreProps, PoapTab } from "./store.ts";

/** Device and browser helpers supplied by the POAP client interface plugin. */
export interface PoapDevice {
  publicUrl(path: string): string;
  copyText(text: string): Promise<boolean>;
  readImage(file: File): Promise<PoapPictureInput>;
  query(key: string): string;
}

/** Face injected into PoapPage by `src/client/index.ts`. */
export interface PoapFace extends PoapDevice {
  readonly hooks: { readonly poap: Source<PoapSnap> };
  readonly createDrop: PoapModel["createDrop"];
  readonly updateDrop: PoapModel["updateDrop"];
  readonly deleteDrop: PoapModel["deleteDrop"];
  readonly claim: PoapModel["claim"];
  readonly grant: PoapModel["grant"];
  readonly revoke: PoapModel["revoke"];
  readonly uploadImage: PoapModel["uploadImage"];
  readonly drawArt: PoapModel["drawArt"];
}

type PoapProps = MainProps<PoapFace, "poap"> & PoapStoreProps;

function DropVisual({
  frame,
  image,
  title,
  cityName,
  id,
  at,
  off,
  size = "",
  useFile,
}: {
  readonly frame: PoapFrame;
  readonly image: PoapImage | null;
  readonly title: string;
  readonly cityName: string;
  readonly id: string;
  readonly at: number;
  readonly off: boolean;
  readonly size?: "" | "sm";
  readonly useFile: PoapProps["useFile"];
}): ReactNode {
  const src = useFile(image?.cid ?? "", image?.type ?? "") ?? "";
  const dt = stampDate(at);
  return (
    <Keepsake
      frame={frame}
      src={src}
      band={cityName}
      no={dt.short}
      off={off}
      size={size}
      date={{ place: cityName, title: title || "POAP", date: dt.full, h: poapHue(id || title || "poap") }}
    />
  );
}

/** Main standalone POAP workbench page at `/poap`. */
export function PoapPage(props: PoapProps): ReactNode {
  const { sub = "", usePoap, useStore, actions, useApps, renderFactorySlot, go, t } = props;
  const snap = usePoap((s) => s);
  const tab = useStore((s) => s.tab);
  const title = useApps((apps) => apps.find((a) => a.name === "poap")?.title ?? t("纪念章"));
  const parts = sub.split("/").filter(Boolean);
  const routeKind = parts[0] ?? "";
  const routeArg = parts[1] ? decodeURIComponent(parts[1]) : "";
  const dropCodes = useMemo(() => recordCodeMap(snap.drops.map((d) => d.id)), [snap.drops]);
  const evCodes = useMemo(() => recordCodeMap(snap.events.map((e) => e.id)), [snap.events]);
  const resolvedDrop = useMemo(
    () =>
      routeArg
        ? (snap.drops.find((d) => d.id === routeArg) ??
          resolveRecordSlug(
            routeArg,
            snap.drops,
            (d) => d.id,
            (d) => d.title,
            dropCodes,
          ))
        : undefined,
    [routeArg, snap.drops, dropCodes],
  );
  const rawEvent = routeKind === "new" ? props.query("event") : "";
  const resolvedInitialEvent = useMemo(
    () =>
      rawEvent
        ? (snap.events.find((e) => e.id === rawEvent)?.id ??
          resolveRecordSlug(
            rawEvent,
            snap.events,
            (e) => e.id,
            (e) => e.title,
            evCodes,
          )?.id ??
          rawEvent)
        : "",
    [rawEvent, snap.events, evCodes],
  );
  const isClaim = routeKind === "claim" && Boolean(routeArg);
  const isSubRoute = isClaim || routeKind === "new" || (routeKind === "studio" && Boolean(routeArg));
  const subTitle = isClaim
    ? resolvedDrop?.title || t("领取纪念章")
    : routeKind === "new"
      ? t("新建纪念章")
      : routeKind === "studio" && routeArg
        ? resolvedDrop?.title || t("发行")
        : undefined;

  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={
        isSubRoute
          ? { label: t("返回"), go: () => (props.up ? props.up("/poap") : go("/poap")) }
          : { label: t("返回桌面"), go: () => go("/") }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: { app: { icon: "p-seal", color: "clay" } },
      ...(isSubRoute ? { goBack: "/poap" } : {}),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  useEffect(() => {
    if (routeKind === "new") {
      actions.setEditing("");
      actions.setTab("studio");
    } else if (routeKind === "studio" && routeArg) {
      actions.setEditing(resolvedDrop?.id ?? routeArg);
      actions.setTab("studio");
    }
  }, [routeKind, routeArg, resolvedDrop?.id, actions]);

  return (
    <div className="frame poap-frame">
      {bar}
      {line}
      <main className="poap-main">
        {routeKind === "claim" && routeArg ? (
          !snap.loaded ? (
            <section className="poap-panel">
              <SectionSkeleton variant="reader" label={subTitle ?? title} />
            </section>
          ) : (
            <ClaimView props={props} snap={snap} dropId={resolvedDrop?.id ?? routeArg} evCodes={evCodes} />
          )
        ) : (
          <Workbench props={props} snap={snap} tab={tab} initialEvent={resolvedInitialEvent} dropCodes={dropCodes} evCodes={evCodes} />
        )}
      </main>
    </div>
  );
}

function ClaimView({
  props,
  snap,
  dropId,
  evCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly dropId: string;
  readonly evCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const { claim, go, query, toast, t, useFile } = props;
  const drop = snap.drops.find((d) => d.id === dropId);
  const [code, setCode] = useState(() => query("s"));
  const [busy, setBusy] = useState(false);

  if (!drop) {
    return (
      <section className="poap-panel">
        <h2>{t("找不到这枚纪念章")}</h2>
      </section>
    );
  }

  const runClaim = async (): Promise<void> => {
    setBusy(true);
    try {
      await claim(drop.id, code);
      toast(t("已领取纪念章"));
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="poap-panel">
      <div className="poap-preview-stage">
        <DropVisual
          frame={drop.frame}
          image={drop.image}
          title={drop.title}
          cityName={snap.city?.name ?? ""}
          id={drop.id}
          at={drop.eventStart || drop.at}
          off={!drop.owned}
          useFile={useFile}
        />
        <h2>{drop.title}</h2>
        {drop.about ? <p className="poap-meta">{drop.about}</p> : null}
        {drop.eventTitle ? <p className="poap-meta">{t("关联活动：{title}", { title: drop.eventTitle })}</p> : null}
      </div>
      {drop.owned ? (
        <div className="poap-actions">
          <span className="poap-pill ok">{t("你已持有这枚纪念章")}</span>
        </div>
      ) : drop.mode === "secret" ? (
        <div className="poap-claim-row">
          <input
            className="poap-input"
            value={code}
            placeholder={t("输入现场口令")}
            aria-label={t("输入现场口令")}
            onChange={(e) => setCode(e.target.value)}
          />
          <Button variant="primary" disabled={busy} onClick={() => void runClaim()}>
            {t("立即领取")}
          </Button>
        </div>
      ) : drop.mode === "checkin" ? (
        <div className="poap-actions">
          <Button variant="primary" disabled={busy || !drop.eligible} onClick={() => void runClaim()}>
            {drop.eligible ? t("签到验证通过，立即领取") : t("请先完成活动签到")}
          </Button>
          {drop.event ? (
            <Button variant="ghost" onClick={() => go(`/events/${recordSlug(drop.event, drop.eventTitle || "", evCodes)}`)}>
              {t("前往活动页")}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="poap-meta">{t("这枚纪念章为手动空投模式，请联系发行人发放。")}</p>
      )}
    </section>
  );
}

function Workbench({
  props,
  snap,
  tab,
  initialEvent,
  dropCodes,
  evCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly tab: PoapTab;
  readonly initialEvent: string;
  readonly dropCodes: ReadonlyMap<string, string>;
  readonly evCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const { actions, t } = props;
  const mine = useMemo(() => snap.drops.filter((d) => d.owned), [snap.drops]);
  const tabs: readonly [PoapTab, string][] = [
    ["mine", t("我的徽章（{n}）", { n: mine.length })],
    ["all", t("城邦全部（{n}）", { n: snap.drops.length })],
    ["studio", t("发行")],
  ];

  return (
    <>
      <div className="poap-top">
        <div className="poap-tabs" role="tablist" aria-label={t("纪念章视图")}>
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`poap-tab${tab === key ? " on" : ""}`}
              onClick={() => {
                actions.setTab(key);
                if (key !== "studio" && props.sub) props.go("/poap", { replace: true });
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <Button
          variant="primary"
          onClick={() => {
            actions.setEditing("");
            actions.setTab("studio");
          }}
        >
          {t("新建纪念章")}
        </Button>
      </div>
      {!snap.loaded ? (
        <SectionSkeleton variant="cards" rows={3} label={t("纪念章视图")} />
      ) : tab === "studio" ? (
        <StudioView props={props} snap={snap} initialEvent={initialEvent} dropCodes={dropCodes} />
      ) : (
        <DropList
          props={props}
          snap={snap}
          drops={tab === "mine" ? mine : snap.drops}
          evCodes={evCodes}
          emptyText={tab === "mine" ? t("暂未领取任何纪念章") : t("本城尚未发行纪念章")}
        />
      )}
    </>
  );
}

function DropList({
  props,
  snap,
  drops,
  evCodes,
  emptyText,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly drops: readonly PoapDrop[];
  readonly evCodes: ReadonlyMap<string, string>;
  readonly emptyText: string;
}): ReactNode {
  const { actions, claim, go, toast, t, useFile } = props;
  const [codes, setCodes] = useState<Readonly<Record<string, string>>>({});
  const [busyId, setBusyId] = useState("");

  if (drops.length === 0) return <p className="poap-empty">{emptyText}</p>;

  const doClaim = async (drop: PoapDrop): Promise<void> => {
    setBusyId(drop.id);
    try {
      await claim(drop.id, codes[drop.id] ?? "");
      toast(t("已领取纪念章"));
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="poap-grid">
      {drops.map((drop) => (
        <article key={drop.id} className="poap-card">
          <div className="poap-card-head">
            <DropVisual
              frame={drop.frame}
              image={drop.image}
              title={drop.title}
              cityName={snap.city?.name ?? ""}
              id={drop.id}
              at={drop.eventStart || drop.at}
              off={!drop.owned}
              size="sm"
              useFile={useFile}
            />
            <div className="poap-card-body">
              <h3>{drop.title}</h3>
              {drop.about ? <p className="poap-meta">{drop.about}</p> : null}
              <p className="poap-meta">
                {drop.eventTitle ? t("活动：{title}", { title: drop.eventTitle }) : t("城邦独立纪念章")}
                {" · "}
                {t("已发放 {n} 枚", { n: drop.count })}
              </p>
              <div className="poap-pills">
                {drop.owned ? <span className="poap-pill ok">{t("已持有")}</span> : null}
                <Unsent pending={drop.pending} />
                <span className="poap-pill">
                  {drop.mode === "checkin" ? t("签到领取") : drop.mode === "secret" ? t("口令 / 扫码") : t("手动空投")}
                </span>
              </div>
            </div>
          </div>
          {!drop.owned && drop.active ? (
            drop.mode === "checkin" ? (
              drop.eligible ? (
                <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                  {t("领取纪念章")}
                </Button>
              ) : (
                <p className="poap-meta">{t("完成活动签到后即可领取")}</p>
              )
            ) : drop.mode === "secret" ? (
              <div className="poap-claim-row">
                <input
                  className="poap-input"
                  value={codes[drop.id] ?? ""}
                  placeholder={t("输入口令领取")}
                  aria-label={t("输入口令领取")}
                  onChange={(e) => setCodes((prev) => ({ ...prev, [drop.id]: e.target.value }))}
                />
                <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                  {t("领取")}
                </Button>
              </div>
            ) : null
          ) : null}
          <div className="poap-actions">
            {drop.event ? (
              <Button variant="ghost" onClick={() => go(`/events/${recordSlug(drop.event, drop.eventTitle || "", evCodes)}`)}>
                {t("查看活动")}
              </Button>
            ) : null}
            {drop.canManage ? (
              <Button
                variant="ghost"
                onClick={() => {
                  actions.setEditing(drop.id);
                  actions.setTab("studio");
                }}
              >
                {t("编辑 / 空投")}
              </Button>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

function StudioView({
  props,
  snap,
  initialEvent,
  dropCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly initialEvent: string;
  readonly dropCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const {
    useStore,
    actions,
    useFile,
    useName,
    createDrop,
    updateDrop,
    deleteDrop,
    grant,
    revoke,
    uploadImage,
    drawArt,
    readImage,
    publicUrl,
    copyText,
    toast,
    t,
  } = props;
  const editingId = useStore((s) => s.editingId);
  const previewOff = useStore((s) => s.previewOff);
  const current = useMemo(() => snap.drops.find((d) => d.id === editingId) ?? null, [snap.drops, editingId]);
  const manageableEvents = useMemo(() => snap.events.filter((e) => e.canManage), [snap.events]);
  const manageableDrops = useMemo(() => snap.drops.filter((d) => d.canManage), [snap.drops]);

  const [title, setTitle] = useState("");
  const [about, setAbout] = useState("");
  const [eventId, setEventId] = useState(initialEvent);
  const [frame, setFrame] = useState<PoapFrame>("stamp");
  const [mode, setMode] = useState<PoapMode>(initialEvent ? "checkin" : "secret");
  const [secret, setSecret] = useState("");
  const [active, setActive] = useState(true);
  const [image, setImage] = useState<PoapImage | null>(null);
  const [artPrompt, setArtPrompt] = useState("");
  const [artList, setArtList] = useState<readonly PoapImage[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [airdropWho, setAirdropWho] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (current) {
      setTitle(current.title);
      setAbout(current.about);
      setEventId(current.event);
      setFrame(current.frame);
      setMode(current.mode);
      setSecret(current.secret);
      setActive(current.active);
      setImage(current.image);
    } else {
      setTitle("");
      setAbout("");
      setEventId(initialEvent);
      setFrame("stamp");
      setMode(initialEvent ? "checkin" : "secret");
      setSecret("");
      setActive(true);
      setImage(null);
    }
  }, [current, initialEvent]);

  const onSave = async (): Promise<void> => {
    setSaving(true);
    try {
      const draft = { title, about, event: eventId, frame, image, mode, secret, active };
      if (current) {
        await updateDrop(current.id, draft);
        toast(t("纪念章配置已更新"));
      } else {
        const id = await createDrop(draft);
        actions.setEditing(id);
        toast(t("纪念章已发行"));
      }
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (): Promise<void> => {
    if (!current) return;
    try {
      await deleteDrop(current.id);
      actions.setEditing("");
      toast(t("已删除纪念章配置"));
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  const onPickFile = async (file: File): Promise<void> => {
    try {
      const pic = await readImage(file);
      const uploaded = await uploadImage(pic);
      setImage(uploaded);
      toast(t("图像已上传"));
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  const onDraw = async (): Promise<void> => {
    setDrawing(true);
    try {
      const list = await drawArt(artPrompt);
      setArtList((prev) => [...list, ...prev]);
      if (list[0]) setImage(list[0]);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setDrawing(false);
    }
  };

  const onGrant = async (): Promise<void> => {
    if (!current || !airdropWho.trim()) return;
    try {
      await grant(current.id, airdropWho.trim());
      setAirdropWho("");
      toast(t("已空投纪念章"));
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  const onRevoke = async (who: string): Promise<void> => {
    if (!current) return;
    try {
      await revoke(current.id, who);
      toast(t("已撤销该持有记录"));
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  const claimUrl = current
    ? publicUrl(
        `/poap/claim/${recordSlug(current.id, current.title, dropCodes)}${current.mode === "secret" && current.secret ? `?s=${encodeURIComponent(current.secret)}` : ""}`,
      )
    : "";

  const copyUrl = async (): Promise<void> => {
    if (!claimUrl) return;
    const ok = await copyText(claimUrl);
    toast(ok ? t("已复制领取链接") : t("复制失败"), !ok);
  };

  return (
    <div className="poap-studio">
      <section className="poap-panel">
        <div className="poap-slot-head">
          <h2>{current ? t("编辑纪念章") : t("发行新纪念章")}</h2>
          {manageableDrops.length ? (
            <select
              className="poap-select"
              style={{ width: "auto" }}
              aria-label={t("选择已有纪念章")}
              value={editingId}
              onChange={(e) => actions.setEditing(e.target.value)}
            >
              <option value="">{t("+ 新建一枚")}</option>
              {manageableDrops.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="poap-field">
          <label htmlFor="poap-title">{t("纪念章名称")}</label>
          <input
            id="poap-title"
            className="poap-input"
            maxLength={POAP_TITLE_MAX}
            placeholder={t("例如：清迈夜谈纪念章")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="poap-field">
          <label htmlFor="poap-about">{t("说明（选填）")}</label>
          <textarea
            id="poap-about"
            className="poap-textarea"
            rows={2}
            maxLength={POAP_ABOUT_MAX}
            placeholder={t("这枚纪念章的纪念意义或领取说明")}
            value={about}
            onChange={(e) => setAbout(e.target.value)}
          />
        </div>

        <div className="poap-field">
          <label htmlFor="poap-event">{t("绑定范围")}</label>
          <select
            id="poap-event"
            className="poap-select"
            value={eventId}
            onChange={(e) => {
              const next = e.target.value;
              setEventId(next);
              if (next === "" && mode === "checkin") setMode("secret");
            }}
          >
            <option value="">{t("城邦独立纪念章（不绑定活动）")}</option>
            {manageableEvents.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
        </div>

        <div className="poap-field">
          <span className="poap-label">{t("发放方式")}</span>
          <div className="poap-seg">
            {(
              [
                ["checkin", t("关联活动签到"), eventId === ""],
                ["secret", t("口令 / 现场扫码"), false],
                ["manual", t("发起人手动空投"), false],
              ] as const
            ).map(([k, label, disabled]) => (
              <button key={k} type="button" aria-pressed={mode === k} disabled={disabled} onClick={() => setMode(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {mode === "secret" ? (
          <div className="poap-field">
            <label htmlFor="poap-secret">{t("领取口令（扫码链接会自动携带）")}</label>
            <input
              id="poap-secret"
              className="poap-input"
              maxLength={POAP_SECRET_MAX}
              placeholder={t("例如：CNX2026")}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
        ) : null}

        <div className="poap-field">
          <span className="poap-label">{t("样式框")}</span>
          <div className="poap-seg">
            {(
              [
                ["stamp", t("邮票")],
                ["badge", t("徽章")],
                ["date", t("文字日戳")],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={frame === k} onClick={() => setFrame(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="poap-field">
          <span className="poap-label">{t("章面图像")}</span>
          <div className="poap-actions">
            <Button onClick={() => fileInput.current?.click()}>
              <Upload aria-hidden />
              {t("上传本地图片")}
            </Button>
            {image ? (
              <Button variant="ghost" onClick={() => setImage(null)}>
                {t("清除图片（改用文字日戳）")}
              </Button>
            ) : null}
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onPickFile(file);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="poap-field">
          <label htmlFor="poap-prompt">{t("AI 绘制候选（可选）")}</label>
          <div className="poap-claim-row">
            <input
              id="poap-prompt"
              className="poap-input"
              maxLength={POAP_PROMPT_MAX}
              placeholder={t("画面描述，例如：海边灯塔，蓝色与橙色邮票风")}
              value={artPrompt}
              onChange={(e) => setArtPrompt(e.target.value)}
            />
            <Button disabled={drawing} onClick={() => void onDraw()}>
              <Sparkles aria-hidden />
              {drawing ? t("绘制中…") : t("绘制四枚")}
            </Button>
          </div>
          {!snap.artAvailable ? <p className="poap-meta">{t("当前城邦未启用 AI 绘图服务，可直接上传图片或使用文字日戳。")}</p> : null}
          {artList.length ? (
            <div className="poap-art-grid">
              {artList.map((pic) => (
                <button
                  key={pic.cid}
                  type="button"
                  className={`poap-art-pick${image?.cid === pic.cid ? " on" : ""}`}
                  onClick={() => setImage(pic)}
                >
                  <DropVisual
                    frame={frame === "date" ? "stamp" : frame}
                    image={pic}
                    title={title}
                    cityName={snap.city?.name ?? ""}
                    id={pic.cid}
                    at={Date.now()}
                    off={false}
                    size="sm"
                    useFile={useFile}
                  />
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="poap-actions">
          <label className="poap-meta" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t("开放领取")}
          </label>
        </div>

        <div className="poap-actions">
          <Button variant="primary" disabled={saving} onClick={() => void onSave()}>
            {current ? t("保存修改") : t("发行纪念章")}
          </Button>
          {current && current.by === snap.me ? (
            <Button variant="danger" onClick={() => void onDelete()}>
              {t("删除配置")}
            </Button>
          ) : null}
        </div>
      </section>

      <aside className="poap-panel">
        <h3>{t("实时预览")}</h3>
        <div className="poap-preview-stage">
          <DropVisual
            frame={frame}
            image={image}
            title={title || t("未命名纪念章")}
            cityName={snap.city?.name ?? ""}
            id={current?.id ?? title}
            at={current?.eventStart || current?.at || Date.now()}
            off={previewOff}
            useFile={useFile}
          />
          <div className="poap-seg">
            <button type="button" aria-pressed={!previewOff} onClick={() => actions.setPreviewOff(false)}>
              {t("已持有效果")}
            </button>
            <button type="button" aria-pressed={previewOff} onClick={() => actions.setPreviewOff(true)}>
              {t("未领取灰态")}
            </button>
          </div>
        </div>

        {current ? (
          <>
            <div className="poap-qr-wrap">
              <Qr value={claimUrl} className="poap-qr" />
              <p className="poap-mono">{claimUrl}</p>
              <Button onClick={() => void copyUrl()}>
                <Copy aria-hidden />
                {t("复制领取链接")}
              </Button>
            </div>

            <div className="poap-field">
              <label htmlFor="poap-airdrop">{t("手动空投（输入 DID 或选择本城居民）")}</label>
              <div className="poap-claim-row">
                <input
                  id="poap-airdrop"
                  className="poap-input"
                  list="poap-residents"
                  placeholder="did:zu:..."
                  value={airdropWho}
                  onChange={(e) => setAirdropWho(e.target.value)}
                />
                <datalist id="poap-residents">
                  {(snap.city?.residents ?? []).map((did) => (
                    <option key={did} value={did} />
                  ))}
                </datalist>
                <Button variant="primary" onClick={() => void onGrant()}>
                  {t("空投")}
                </Button>
              </div>
            </div>

            <div className="poap-field">
              <span className="poap-label">{t("已持有名单（{n}）", { n: current.holders.length })}</span>
              {current.holders.length ? (
                <ul className="poap-holders">
                  {current.holders.map((h) => (
                    <HolderRow
                      key={h.who}
                      who={h.who}
                      via={h.via}
                      pending={h.pending}
                      useName={useName}
                      onRevoke={() => void onRevoke(h.who)}
                      t={t}
                    />
                  ))}
                </ul>
              ) : (
                <p className="poap-meta">{t("暂无持有者")}</p>
              )}
            </div>
          </>
        ) : (
          <p className="poap-meta">{t("发行后将自动生成领取二维码与手动空投名单。")}</p>
        )}
      </aside>
    </div>
  );
}

function HolderRow({
  who,
  via,
  pending,
  useName,
  onRevoke,
  t,
}: {
  readonly who: string;
  readonly via: "checkin" | "secret" | "grant";
  readonly pending: boolean;
  readonly useName: PoapProps["useName"];
  readonly onRevoke: () => void;
  readonly t: PoapProps["t"];
}): ReactNode {
  const name = useName(who);
  return (
    <li>
      <span>
        <strong>{name}</strong>
        {" · "}
        <span className="poap-meta">{via === "checkin" ? t("签到") : via === "secret" ? t("口令") : t("空投")}</span>
        <Unsent pending={pending} />
      </span>
      <Button variant="ghost" onClick={onRevoke}>
        {t("撤销")}
      </Button>
    </li>
  );
}
