import {
  type AppContext,
  derive,
  type FileRef,
  fileCid,
  keepFields,
  localReady,
  newKey,
  type PAGE_SERVICES,
  ref,
  refusal,
} from "@pol/app-kit";
import {
  POAP_ABOUT_MAX,
  POAP_PROMPT_MAX,
  POAP_SECRET_MAX,
  POAP_TITLE_MAX,
  type PoapDrop,
  type PoapDropDraft,
  type PoapEventOption,
  type PoapFrame,
  type PoapHolder,
  type PoapImage,
  type PoapMode,
  type PoapModel,
  type PoapOrigin,
  type PoapSnap,
} from "./model.ts";
import { Claims, type DropBody, Drops, Grants } from "./records.ts";
import { poapUnit } from "./units.ts";

/** Context required by the POAP domain plugin. */
export type PoapCtx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.art">;

const EMPTY_POAP: PoapSnap = {
  loaded: false,
  me: "",
  city: null,
  artAvailable: false,
  drops: [],
  events: [],
};

const kept = keepFields<PoapSnap>;

const clip = (s: string, max: number): string => [...s.trim()].slice(0, max).join("").trim();

const normCode = (s: string): string => s.trim().toLowerCase();

const imageOf = (file: FileRef | undefined): PoapImage | null =>
  file ? { cid: fileCid(file), type: file.mime, size: Number(file.size) } : null;

const ART_POLL_MAX = 60;
const ART_POLL_MS = 1_500;

/** Builds the POAP domain model over local projections, files, and optional `svc.art`. */
export function poapOf(ctx: PoapCtx): PoapModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(poapUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const knownFiles = new Map<string, FileRef>();
  let dropRecords = new Map<string, { readonly by: string; readonly key: string; readonly event: string }>();
  let last: PoapSnap = EMPTY_POAP;

  const poap = derive([slice, slice.status, ctx.city.source], (data, status, view): PoapSnap => {
    if (!status.ready) return last;
    const me = view.me ?? "";
    const coordinators = new Set(view.holders.coordinator);
    const residents = new Set(view.residents);
    const isCoord = me !== "" && coordinators.has(me);
    const isResident = me !== "" && (residents.has(me) || isCoord);
    const happenings = data.events(view);
    const eventById = new Map(happenings.map((h) => [h.ref, h]));
    const eventSeen = new Map<string, ReadonlySet<string>>();
    const eventHosts = new Map<string, ReadonlySet<string>>();

    for (const h of happenings) {
      eventSeen.set(h.ref, new Set(h.seen));
      eventHosts.set(h.ref, new Set(h.hosts));
    }

    const canManageEvent = (eventRef: string, who: string): boolean => {
      if (who === "") return false;
      if (coordinators.has(who)) return true;
      return eventHosts.get(eventRef)?.has(who) ?? false;
    };

    const canAuthorDrop = (by: string, eventRef: string): boolean => {
      if (eventRef !== "") {
        const h = eventById.get(eventRef);
        if (!h) return coordinators.has(by);
        return coordinators.has(by) || (eventHosts.get(eventRef)?.has(by) ?? false);
      }
      return coordinators.has(by) || residents.has(by);
    };

    const claimsByDrop = new Map<string, typeof data.claims>();
    for (const c of data.claims) {
      const list = claimsByDrop.get(c.key) ?? [];
      claimsByDrop.set(c.key, [...list, c]);
    }

    const grantsByDrop = new Map<string, typeof data.grants>();
    for (const g of data.grants) {
      const list = grantsByDrop.get(g.body.drop) ?? [];
      grantsByDrop.set(g.body.drop, [...list, g]);
    }

    const nextKeys = new Map<string, { readonly by: string; readonly key: string; readonly event: string }>();
    const drops: PoapDrop[] = [];

    for (const item of data.drops) {
      const eventRef = item.body.event ?? "";
      if (!canAuthorDrop(item.by, eventRef)) continue;
      if (item.body.image) knownFiles.set(fileCid(item.body.image), item.body.image);

      const id = ref(item.by, item.key);
      nextKeys.set(id, { by: item.by, key: item.key, event: eventRef });

      const mode: PoapMode = item.body.mode ?? (eventRef ? "checkin" : "secret");
      const frame: PoapFrame = item.body.frame ?? "stamp";
      const secret = item.body.secret ?? "";
      const active = item.body.active !== false;
      const ev = eventRef ? eventById.get(eventRef) : undefined;
      const seenSet = eventRef ? eventSeen.get(eventRef) : undefined;
      const canGrant = (who: string): boolean => (eventRef ? canManageEvent(eventRef, who) : who === item.by || coordinators.has(who));

      const holdersMap = new Map<string, PoapHolder>();

      const dropClaims = claimsByDrop.get(id) ?? [];
      for (const c of dropClaims) {
        let via: PoapOrigin | null = null;
        if (mode === "checkin") {
          if (seenSet?.has(c.by)) via = "checkin";
        } else if (mode === "secret") {
          if (secret !== "" && normCode(c.body.code ?? "") === normCode(secret)) via = "secret";
        }
        if (!via) continue;
        const prev = holdersMap.get(c.by);
        if (!prev || c.at >= prev.at) {
          holdersMap.set(c.by, { who: c.by, at: c.at, via, by: c.by, pending: c.pending });
        }
      }

      const dropGrants = [...(grantsByDrop.get(id) ?? [])]
        .filter((g) => canGrant(g.by))
        .sort((a, b) => a.at - b.at || (a.by < b.by ? -1 : 1));
      const latestGrant = new Map<string, (typeof dropGrants)[number]>();
      for (const g of dropGrants) latestGrant.set(g.body.who, g);

      for (const [who, g] of latestGrant) {
        if (g.body.ok) {
          holdersMap.set(who, { who, at: g.at, via: "grant", by: g.by, pending: g.pending });
        } else {
          const prev = holdersMap.get(who);
          if (prev && g.at >= prev.at) holdersMap.delete(who);
        }
      }

      const holders = [...holdersMap.values()].sort((a, b) => b.at - a.at || (a.who < b.who ? -1 : 1));
      const mine = me ? holdersMap.get(me) : undefined;
      const canManage = me !== "" && canGrant(me);
      const eligible =
        me !== "" && active && !mine && (mode === "checkin" ? Boolean(seenSet?.has(me)) : mode === "secret" ? secret !== "" : false);

      drops.push({
        id,
        key: item.key,
        by: item.by,
        at: item.at,
        title: item.body.title,
        about: item.body.about ?? "",
        event: eventRef,
        eventTitle: ev?.body.title ?? "",
        eventStart: ev?.body.start ?? 0,
        eventTz: ev?.body.tz ?? "",
        frame,
        image: imageOf(item.body.image),
        mode,
        secret: canManage ? secret : "",
        active,
        pending: item.pending,
        canManage,
        owned: Boolean(mine),
        ownedAt: mine?.at ?? null,
        ownedVia: mine?.via ?? null,
        eligible,
        holders,
      });
    }

    drops.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    dropRecords = nextKeys;

    const events: PoapEventOption[] = happenings
      .filter((h) => h.standing === "on" || canManageEvent(h.ref, me))
      .sort((a, b) => b.body.start - a.body.start)
      .map((h) => ({
        id: h.ref,
        title: h.body.title,
        start: h.body.start,
        tz: h.body.tz ?? "",
        canManage: canManageEvent(h.ref, me),
        checkedIn: me !== "" && (eventSeen.get(h.ref)?.has(me) ?? false),
      }));

    const next: PoapSnap = {
      loaded: true,
      me,
      city: {
        id: view.did,
        name: view.label,
        residents: [...view.residents],
        canIssueCity: isResident,
      },
      artAvailable: Boolean(ctx["svc.art"]),
      drops,
      events,
    };
    last = kept(last, next);
    return last;
  });

  const requireSignedIn = (): { readonly me: string; readonly city: string } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    if (me === "") throw refusal("请先登录身份后再操作");
    return { me, city: view.did };
  };

  const resolveFileRef = async (image: PoapImage | null | undefined): Promise<FileRef | undefined> => {
    if (!image) return undefined;
    const cached = knownFiles.get(image.cid);
    if (cached) return cached;
    const bytes = await ctx.files.read(image.cid);
    if (!bytes) throw refusal("未能读取纪念章图像，请重新上传");
    const put = await ctx.files.put(bytes, image.type || "image/png");
    knownFiles.set(put.cid, put.ref);
    return put.ref;
  };

  const buildBody = async (draft: PoapDropDraft, eventRef: string): Promise<DropBody> => {
    const title = clip(draft.title, POAP_TITLE_MAX);
    if (title === "") throw refusal("请先填写纪念章名称");
    const about = clip(draft.about ?? "", POAP_ABOUT_MAX);
    const mode: PoapMode = draft.mode;
    if (mode === "checkin" && eventRef === "") {
      throw refusal("仅关联活动的纪念章可使用签到领取模式");
    }
    const secret = clip(draft.secret ?? "", POAP_SECRET_MAX);
    if (mode === "secret" && secret === "") {
      throw refusal("口令 / 扫码模式请先设置领取口令");
    }
    const imageRef = await resolveFileRef(draft.image);
    return {
      title,
      ...(about ? { about } : {}),
      ...(eventRef ? { event: eventRef } : {}),
      frame: draft.frame,
      ...(imageRef ? { image: imageRef } : {}),
      mode,
      ...(mode === "secret" ? { secret } : {}),
      active: draft.active !== false,
    };
  };

  const guardManageEvent = (eventRef: string): void => {
    const snapNow = poap.getSnapshot();
    if (eventRef === "") {
      if (!snapNow.city?.canIssueCity) throw refusal("仅本城居民或协调者可发行城邦纪念章");
      return;
    }
    const ev = snapNow.events.find((e) => e.id === eventRef);
    const view = ctx.city.source.getSnapshot();
    const isCoord = view.me !== undefined && view.holders.coordinator.includes(view.me);
    if (!isCoord && !ev?.canManage) throw refusal("仅活动发起人或协调者可发行此活动纪念章");
  };

  const waitPause = async (ms: number): Promise<void> => {
    if (ctx.clock.pause) await ctx.clock.pause(ms);
  };

  return {
    sources: { poap },
    async createDrop(draft) {
      await localReady(slice);
      poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const eventRef = (draft.event ?? "").trim();
      guardManageEvent(eventRef);
      const body = await buildBody(draft, eventRef);
      const key = newKey(ctx.clock.now(), body.title);
      await Drops.put(ctx.store, { key, to: city, body });
      return ref(me, key);
    },
    async updateDrop(dropId, draft) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const existing = snapNow.drops.find((d) => d.id === dropId);
      const meta = dropRecords.get(dropId);
      if (!existing || !meta) throw refusal("找不到这枚纪念章");
      if (!existing.canManage) throw refusal("无权修改这枚纪念章");
      if (meta.by !== me) throw refusal("仅发行者本人可修改原配置，你仍可空投或新建一枚");
      const eventRef = (draft.event ?? existing.event).trim();
      guardManageEvent(eventRef);
      const body = await buildBody(draft, eventRef);
      await Drops.put(ctx.store, { key: meta.key, to: city, body });
      return true;
    },
    async deleteDrop(dropId) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const existing = snapNow.drops.find((d) => d.id === dropId);
      const meta = dropRecords.get(dropId);
      if (!existing || !meta) return false;
      if (!existing.canManage || meta.by !== me) throw refusal("仅发行者本人可删除纪念章配置");
      await Drops.remove(ctx.store, { key: meta.key, to: city });
      return true;
    },
    async claim(dropId, secret = "") {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.active) throw refusal("这枚纪念章已暂停领取");
      if (drop.owned) return false;
      if (drop.mode === "manual") throw refusal("这枚纪念章由发行人手动空投");
      if (drop.mode === "checkin") {
        const ev = snapNow.events.find((e) => e.id === drop.event);
        if (!ev?.checkedIn) throw refusal("请先完成本场活动签到后再领取");
        await Claims.put(ctx.store, { key: drop.id, to: city, body: {} });
        return true;
      }
      const rawDrop = slice.getSnapshot().drops.find((d) => ref(d.by, d.key) === drop.id);
      const expected = rawDrop?.body.secret ?? "";
      const entered = clip(secret, POAP_SECRET_MAX);
      if (entered === "" || normCode(entered) !== normCode(expected)) {
        throw refusal("领取口令不正确");
      }
      if (me === "") throw refusal("请先登录身份后再操作");
      await Claims.put(ctx.store, { key: drop.id, to: city, body: { code: entered } });
      return true;
    },
    async grant(dropId, who, note = "") {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.canManage) throw refusal("仅发行人或协调者可空投纪念章");
      const target = who.trim();
      if (!target.startsWith("did:")) throw refusal("请输入有效的身份 DID");
      const trimmedNote = clip(note, 200);
      await Grants.put(ctx.store, {
        key: `${drop.id}~${target}`,
        to: city,
        body: { drop: drop.id, who: target, ok: true, ...(trimmedNote ? { note: trimmedNote } : {}) },
      });
      return true;
    },
    async revoke(dropId, who) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.canManage) throw refusal("仅发行人或协调者可撤销纪念章");
      const target = who.trim();
      if (!target.startsWith("did:")) throw refusal("请输入有效的身份 DID");
      await Grants.put(ctx.store, {
        key: `${drop.id}~${target}`,
        to: city,
        body: { drop: drop.id, who: target, ok: false },
      });
      return true;
    },
    async uploadImage(picture) {
      if (!/^image\//.test(picture.type)) throw refusal("仅支持图片文件");
      const keptFile = await ctx.files.put(picture.bytes, picture.type);
      knownFiles.set(keptFile.cid, keptFile.ref);
      return { cid: keptFile.cid, type: keptFile.ref.mime, size: Number(keptFile.ref.size) };
    },
    async drawArt(prompt) {
      const art = ctx["svc.art"];
      if (!art) throw refusal("本城尚未启用纪念章绘制");
      const clean = clip(prompt, POAP_PROMPT_MAX);
      if (clean === "") throw refusal("请先填写画面描述");
      const { job } = await art.call("start", { prompt: clean, n: 4, aspect: "1:1" });
      for (let i = 0; i < ART_POLL_MAX; i++) {
        const res = await art.call("get", { job });
        if (res.done) {
          const out: PoapImage[] = [];
          for (const pic of res.pictures) {
            const fileRef: FileRef = { $type: "blob", ref: pic.ref, mime: pic.mime, size: pic.size };
            const cid = fileCid(fileRef);
            knownFiles.set(cid, fileRef);
            out.push({ cid, type: pic.mime, size: Number(pic.size) });
          }
          if (out.length === 0 && res.failed) throw refusal(res.failed);
          return out;
        }
        await waitPause(ART_POLL_MS);
      }
      throw refusal("绘制超时，请稍后再试");
    },
  };
}
