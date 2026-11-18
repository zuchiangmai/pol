// 护照: the person's identity, the cities they live in or visit (specs/city.md),
// joining a city, and a code that shows who they are. It keeps V0.2's
// passport booklet as it was (the holder page, one visa page per city, the
// empty page; apps/web/src/passport.css); underneath, a visa is residence
// worked out from the city's chain, and a code is a signed pol/passport record
// that anyone can check against the signer's DID document. It belongs to the
// boot group (real ctx, zumind 0132) and draws through passport.page.

import { field, fields } from "@pol/boot/config";
import { type City, readCity, type View, v } from "@pol/device";
import {
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  bodyMatches,
  Cid,
  decode,
  encode,
  fromHex,
  type Header,
  hasRole,
  ROLE_TYPE,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-passport";
export const about = { title: "护照", summary: "本人的身份，和住在、参观的城", version: pkg.version, home: "/passport" };
export const inject = ["slots", "store", "keys"];

export const PASSPORT_TYPE = "pol/passport";
/** A code shows who someone is for this long (V0.2's FRESH). */
export const CODE_MS = 90_000;
/** While it is shown, the code is signed again this often (V0.2's REDO); the bar under it runs this long. */
export const REDO_MS = 30_000;

export interface Config {
  readonly city: string;
  readonly label: string;
}

export const Config = fields<Config>({ city: field.string(""), label: field.string("本城") });

/** A city's hue on its visa page, from its DID, as V0.2 coloured each city's paper by its fingerprint. */
export function hue(city: string): number {
  let h = 0;
  for (const ch of city) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

interface Shown {
  readonly city: string | undefined;
  readonly text: string;
}

export function apply(ctx: Context, config: Config): void {
  const cities: string[] = config.city ? [config.city] : [];
  const towns = new Map<string, City>();
  const errors = new Map<string, string>();
  let shown: Shown | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  // The booklet: the first page in view and how many fit across (two when it lies open on a wide screen).
  let page = 0;
  let per = 1;
  let invite = "";
  let pasted = "";
  let checked: string | undefined;
  let loading = false;
  let loadedAt = 0;

  const me = (): string | undefined => ctx.keys.did();
  const label = (city: string): string => (city === config.city ? config.label : `${city.slice(0, 12)}…`);
  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

  async function load(): Promise<void> {
    loading = true;
    await Promise.all(
      cities.map(async (city) => {
        try {
          towns.set(city, await readCity(ctx.store, city));
          errors.delete(city);
        } catch (err) {
          errors.set(city, message(err));
        }
      }),
    );
    loading = false;
    loadedAt = Date.now();
    ctx.slots.refresh();
  }

  /** After a join, the city admits it in its own time: read again until it has, for a few seconds. */
  async function waitForAdmission(city: string): Promise<void> {
    const did = me();
    for (let i = 0; i < 10 && did; i++) {
      const town = await readCity(ctx.store, city);
      towns.set(city, town);
      if (town.state.residents.has(did)) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /** Joins a city: a city/role join after its latest governance record; with an invitation, listing it and carrying its secret. */
  async function join(city: string): Promise<void> {
    const did = me();
    if (!did) return;
    const [inviteCid, secret] = invite.includes(".") ? invite.split(".", 2) : [undefined, undefined];
    for (let attempt = 0; attempt < 2; attempt++) {
      const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
      const prev = [...(latest ? [latest] : []), ...(inviteCid ? [Cid.parse(inviteCid)] : [])];
      const body: ValueMap = { who: did, kind: "resident", ok: true, ...(secret ? { code: fromHex(secret) } : {}) };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `join-${Date.now()}`, to: city, body, prev });
        invite = "";
        return;
      } catch (err) {
        // The chain moved on in between (specs/city.md "The Chain"): read the latest and sign again, once.
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  /** A code that shows who this person is, and the city they show it for. */
  async function code(city: string | undefined): Promise<string> {
    const did = me();
    if (!did) throw new Error("没有身份");
    const body: ValueMap = city ? { city } : {};
    const keys = ctx.get("keys");
    if (!keys) throw new Error("没有身份");
    const header = await keys.sign({ by: did, type: PASSPORT_TYPE, key: crypto.randomUUID(), at: Date.now(), body: bodyCid(body) });
    return base64urlEncode(encode({ h: header, b: body }));
  }

  /** Checks a code: signed by the DID it names, recent, and what it shows. */
  async function check(text: string): Promise<string> {
    const { h, b } = decode(base64urlDecode(text.trim())) as { h: Header; b: ValueMap };
    if (h.type !== PASSPORT_TYPE || !(await ctx.store.verify(h)) || !bodyMatches(h, encode(b))) return "这个码验不过。";
    const age = Date.now() - Number(h.at);
    if (age > CODE_MS || age < -60_000) return "这个码过期了。";
    const city = typeof b.city === "string" ? b.city : undefined;
    if (!city) return `是 ${h.by} 本人。`;
    const town = await readCity(ctx.store, city);
    return town.state.residents.has(h.by) ? `是 ${h.by} 本人，${label(city)}居民。` : `是 ${h.by} 本人，不是${label(city)}居民。`;
  }

  function act(fn: () => Promise<void>, onError: (text: string) => void): () => Promise<void> {
    return async () => {
      try {
        await fn();
      } catch (err) {
        onError(message(err));
      }
      ctx.slots.refresh();
    };
  }

  /** Opens the code sheet for a city (or for the person alone) and signs it again every REDO_MS while it is open. */
  async function show(city: string | undefined): Promise<void> {
    close();
    shown = { city, text: await code(city) };
    timer = setInterval(() => {
      void code(city).then(
        (text) => {
          if (shown?.city === city) shown = { city, text };
          ctx.slots.refresh();
        },
        () => {},
      );
    }, REDO_MS);
  }

  function close(): void {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    shown = undefined;
  }
  ctx.effect(() => close, "passport code timer");

  // ---- pages ----

  function holder(did: string): View {
    const visas = cities.filter((c) => towns.get(c)?.state.residents.has(did)).length;
    const mrz = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "<");
    const id = did.replace(/^did:zu:/, "");
    return v(
      "article",
      { class: "pp-page pp-holder" },
      v("p", { class: "pp-kicker" }, "护照"),
      v("div", { class: "pp-photo" }, v("sigil", { value: did, size: 132 })),
      v("h2", { class: "pp-name none" }, "持照人"),
      v("p", { class: "pp-id mono" }, `${did.slice(0, 24)}…`),
      v("dl", { class: "pp-facts" }, v("div", {}, v("dt", {}, "签证"), v("dd", {}, visas))),
      v(
        "button",
        {
          class: "pp-btn primary pp-show",
          onClick: act(
            () => show(undefined),
            (t) => errors.set("me", t),
          ),
        },
        "身份码",
      ),
      errors.get("me") && v("p", { class: "pp-to" }, errors.get("me")),
      v(
        "div",
        { class: "pp-mrz" },
        v("span", {}, `P<ZU<${mrz(id).slice(0, 39)}`.padEnd(44, "<")),
        v("span", {}, `${mrz(id).slice(0, 24)}<<<`.padEnd(44, "<")),
      ),
    );
  }

  function visa(city: string, did: string): View {
    const town = towns.get(city);
    const resident = town?.state.residents.has(did) ?? false;
    const coordinator = town ? hasRole(town.state, did, "coordinator") : false;
    const visit = !resident;
    const error = errors.get(city);
    return v(
      "article",
      { class: visit ? "pp-page pp-visa pp-turn visit" : "pp-page pp-visa pp-turn", vars: { "--h": hue(city) } },
      v(
        "div",
        { class: "pp-card" },
        v(
          "div",
          { class: "pp-face pp-front" },
          v(
            "p",
            { class: "pp-kicker" },
            resident ? "签证" : "参观",
            city === config.city && [" ", v("span", { class: "pp-here" }, "当前所在")],
          ),
          v(
            "div",
            { class: "pp-city" },
            v("sigil", { value: city, size: 56 }),
            v(
              "div",
              { class: "grow" },
              v("h2", {}, label(city)),
              v("p", {}, town ? `${town.state.residents.size} 位居民` : loading ? "…" : ""),
            ),
          ),
          v("span", { class: "pp-seal" }, coordinator ? "协调者" : resident ? "居民" : "参观"),
          v(
            "div",
            { class: "pp-acts" },
            resident
              ? v(
                  "button",
                  {
                    class: "pp-btn primary",
                    onClick: act(
                      () => show(city),
                      (t) => errors.set(city, t),
                    ),
                  },
                  "出示签证",
                )
              : [
                  v(
                    "div",
                    { class: "field" },
                    v("input", { placeholder: "邀请码（可不填）", value: invite, onInput: (t) => (invite = t.trim()) }),
                  ),
                  v(
                    "button",
                    {
                      // The city's host answers a join: with no way to the city the button says so (the shell's `net`).
                      class: "pp-btn primary net",
                      onClick: act(
                        async () => {
                          await join(city);
                          await waitForAdmission(city);
                          await load();
                        },
                        (t) => errors.set(city, t),
                      ),
                    },
                    "申请加入",
                  ),
                ],
          ),
          visit && v("p", { class: "pp-to" }, "发送至本城"),
          error && v("p", { class: "pp-to" }, error),
        ),
      ),
    );
  }

  function blank(): View {
    return v("article", { class: "pp-page pp-blank" }, v("p", { class: "pp-kicker" }, "签证"), v("p", { class: "pp-empty" }, "暂无签证"));
  }

  /** The code, as V0.2 showed it: a sheet over the booklet, the navy card with a QR and a bar that runs until it is signed again. */
  function codeSheet(did: string, open: Shown): View {
    const town = open.city ? towns.get(open.city) : undefined;
    const role = town && hasRole(town.state, did, "coordinator") ? "协调者" : "居民";
    return v(
      "div",
      { class: "sheet-wrap on" },
      v("div", { class: "sheet-dim", onClick: () => close() }),
      v(
        "div",
        { class: "sheet" },
        v(
          "div",
          { class: "pp-code" },
          v("p", { class: "pp-code-t" }, "身份码"),
          v(
            "div",
            { class: "pp-code-who" },
            v("b", {}, `${did.slice(0, 16)}…`),
            open.city && v("span", { class: "pp-code-city" }, `${label(open.city)} · ${role}`),
          ),
          v("div", { class: "pp-code-qr" }, v("qr", { value: open.text })),
          v("div", { class: "pp-code-bar" }, v("i", {})),
          v("p", { class: "pp-code-text mono" }, open.text),
          v("div", { class: "pp-code-acts" }, v("button", { class: "link", onClick: () => close() }, "关闭")),
        ),
      ),
    );
  }

  function sheet(): View {
    return v(
      "article",
      { class: "pp-page" },
      v("p", { class: "pp-kicker" }, "身份码"),
      v("div", { class: "field" }, v("input", { placeholder: "粘贴别人的码", value: pasted, onInput: (t) => (pasted = t) })),
      v(
        "button",
        {
          class: "pp-btn",
          onClick: act(
            async () => {
              checked = await check(pasted);
            },
            (t) => (checked = t),
          ),
        },
        "验证",
      ),
      checked && v("p", { class: "pp-to" }, checked),
    );
  }

  /** The booklet's pages, in order: the holder, a visa per city (or the empty page), the code page. */
  function pages(did: string): View[] {
    return [holder(did), ...(cities.length > 0 ? cities.map((c) => visa(c, did)) : [blank()]), sheet()];
  }
  const last = (did: string | undefined): number => (did ? pages(did).length - 1 : 0);

  ctx.slots.register("passport.page", (): View => {
    const did = me();
    // Read the city again when what is drawn is old; not while the code is open, so its bar is not restarted.
    if (did && !shown && !loading && cities.length > 0 && Date.now() - loadedAt > 5000) void load();
    return v(
      "div",
      { class: "frame" },
      v(
        "div",
        { class: "pp" },
        v(
          "header",
          { class: "pp-bar" },
          v("a", { class: "home ghost", href: "/", title: "返回首页" }, v("icon", { name: "i-left" })),
          v("span", { class: "pp-title" }, "护照"),
          v("span", { class: "pp-icon" }),
        ),
        v(
          "div",
          { class: "pp-desk" },
          v(
            "button",
            {
              class: "pp-flip prev",
              title: "上一页",
              onClick: () => {
                page = Math.max(0, page - per);
              },
            },
            v("icon", { name: "i-left" }),
          ),
          v(
            "div",
            {
              class: "pp-book",
              pager: {
                page,
                per,
                onPage: (p, n) => {
                  page = p;
                  per = n;
                },
              },
            },
            did
              ? pages(did)
              : v(
                  "article",
                  { class: "pp-page pp-holder pp-guest" },
                  v("p", { class: "pp-kicker" }, "护照"),
                  v("h2", { class: "pp-name" }, "欢迎"),
                  v(
                    "div",
                    { class: "pp-fork" },
                    v("a", { class: "pp-btn", href: "/new" }, "新建身份"),
                    v("a", { class: "pp-btn", href: "/receive" }, "登录已有账号"),
                  ),
                ),
          ),
          v(
            "button",
            {
              class: "pp-flip next",
              title: "下一页",
              onClick: () => {
                page = Math.min(last(did), page + per);
              },
            },
            v("icon", { name: "i-right" }),
          ),
        ),
        did &&
          v(
            "nav",
            { class: "pp-dots" },
            pages(did).map((_, i) =>
              v("i", {
                class: i >= page && i < page + per ? "on" : "",
                onClick: () => {
                  page = i - (i % per);
                },
              }),
            ),
          ),
      ),
      did && shown && codeSheet(did, shown),
    );
  });
}
