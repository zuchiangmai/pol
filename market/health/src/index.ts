// 健康: a person's own health readings (weight, blood pressure, glucose,
// heart rate, temperature). A reading is a health/reading item kept on this
// device only, through ctx.data; the app signs no record, so there is no
// office to judge. It also shows the person's DID as a QR code for a lab's
// desk to scan. Receiving results from the lab waits on the city's lab
// service.
//
// Where the page draws views (packages/ui), 健康 is V0.2's health app: its
// own encrypted database on this device, with what it takes from the app
// (space.ts): the person, the health space's secret and scratch, and the
// health/key, health/result and health/receipt records it exchanges with the
// city's desk. Elsewhere it is the page below.

import {
  type AppContext,
  definePage,
  fromInput,
  type Grants,
  type Infer,
  local,
  moment,
  newKey,
  PAGE_SERVICES,
  type Page,
  record,
  type Schema,
  s,
  toInput,
  ui,
  v,
} from "@pol/app-kit";
import { RESULT_MAX } from "@pol/app-kit/views/health";
import { healthOf, type KeyBody, type ReceiptBody, type ResultBody } from "./space.ts";

export const name = "health";
export const inject = [...PAGE_SERVICES, "data", "random"] as const;
export const grants: Grants = {
  keys: { types: ["health/key", "health/receipt"] },
  data: {
    read: ["health/reading", "health/secret", "health/scratch"],
    write: ["health/reading", "health/secret", "health/scratch"],
  },
};

/** The person's public key for results (X25519, base64url: 43 characters). */
export const Keys = record<KeyBody>("health/key", s.object({ pk: s.string(64) }));
/** A result a desk sealed to a person's key; `to` is the person. */
export const Results = record<ResultBody>("health/result", s.object({ to: s.string(500), ct: s.string(RESULT_MAX) }));
/** The person's word that a result arrived. */
export const Receipts = record<ReceiptBody>("health/receipt", s.object({ result: s.string(1200) }));

const bytes32: Schema<Uint8Array> = { is: (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32 };
/** The health space's secret, where V0.2's box key stood. */
export const Secrets = local("health/secret", s.object({ key: bytes32 }));
/** V0.2's scratch, a value as JSON text under V0.2's key name. */
export const Scratch = local("health/scratch", s.object({ json: s.string(1_000_000) }));

const KINDS = ["weight", "pressure", "glucose", "heart", "temp"] as const;
type Kind = (typeof KINDS)[number];

const ReadingValue = s.object({
  kind: s.oneOf(...KINDS),
  a: s.number(),
  /** Blood pressure's second number. */
  b: s.optional(s.number()),
  at: s.int(),
  note: s.optional(s.string(500)),
});
export type Reading = Infer<typeof ReadingValue>;
export const Readings = local("health/reading", ReadingValue);

const LABEL: Record<Kind, string> = { weight: "体重", pressure: "血压", glucose: "血糖", heart: "心率", temp: "体温" };
const UNIT: Record<Kind, string> = { weight: "kg", pressure: "mmHg", glucose: "mmol/L", heart: "次/分", temp: "°C" };

const isKind = (x: string | undefined): x is Kind => (KINDS as readonly string[]).includes(x ?? "");

/** 62.5 kg, 120/80 mmHg */
export function show(r: Reading): string {
  return `${r.b === undefined ? r.a : `${r.a}/${r.b}`} ${UNIT[r.kind]}`;
}

type Ctx = AppContext<(typeof inject)[number]>;

interface Draft {
  kind: Kind;
  a: string;
  b: string;
  at: string;
  note: string;
}

interface State {
  /** Newest first. */
  readings: Reading[];
  draft: Draft | undefined;
}

/** The number a field holds; undefined when it holds none above zero. */
function amount(text: string): number | undefined {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function apply(ctx: Ctx): void {
  ctx.slots.show("health", healthOf(ctx, { Keys, Results, Receipts, Secrets, Scratch }));

  const load = async (page: Page<State>): Promise<void> => {
    const kept = await Readings.list(ctx.data);
    page.set({ readings: kept.map((item) => item.value).sort((x, y) => y.at - x.at) });
  };

  const draftFor = (page: Page<State>, kind: Kind): Draft => {
    const { draft } = page.state;
    if (draft?.kind === kind) return draft;
    const fresh: Draft = { kind, a: "", b: "", at: toInput(ctx.clock.now(), ctx.clock.zone()), note: "" };
    page.set({ draft: fresh });
    return fresh;
  };

  /** What the draft says, when it says a reading. */
  const read = (draft: Draft): Reading | undefined => {
    const a = amount(draft.a);
    const b = draft.kind === "pressure" ? amount(draft.b) : undefined;
    const at = fromInput(draft.at, ctx.clock.zone());
    if (a === undefined || at === undefined || (draft.kind === "pressure" && b === undefined)) return undefined;
    const note = draft.note.trim();
    return { kind: draft.kind, a, ...(b === undefined ? {} : { b }), at, ...(note === "" ? {} : { note }) };
  };

  const save = (page: Page<State>, draft: Draft): void => {
    const reading = read(draft);
    if (!reading) return;
    page.run(async () => {
      await Readings.put(ctx.data, newKey(ctx.clock.now(), `${reading.kind} ${reading.a} ${reading.at}`), reading);
      page.set({ draft: undefined });
      page.go(`k/${reading.kind}`);
      await load(page);
    });
  };

  const add = (page: Page<State>, kind: Kind): ui.View => {
    const draft = draftFor(page, kind);
    const edit = (patch: Partial<Draft>): void => page.set({ draft: { ...draft, ...patch } });
    const pressure = kind === "pressure";
    return ui.page(
      { title: `记一次${LABEL[kind]}`, back: () => page.go(`k/${kind}`) },
      ui.form(
        ui.field(
          pressure ? "收缩压" : "数值",
          ui.input(draft.a, (a) => edit({ a }), { type: "number" }),
          UNIT[kind],
        ),
        pressure &&
          ui.field(
            "舒张压",
            ui.input(draft.b, (b) => edit({ b }), { type: "number" }),
            UNIT[kind],
          ),
        ui.field(
          "时间",
          ui.input(draft.at, (at) => edit({ at }), { type: "datetime-local" }),
        ),
        ui.field(
          "备注",
          ui.input(draft.note, (note) => edit({ note })),
        ),
        ui.actions(ui.button("保存", () => save(page, draft), { tone: "accent", disabled: page.busy || !read(draft) })),
      ),
    );
  };

  const history = (page: Page<State>, kind: Kind): ui.View => {
    const zone = ctx.clock.zone();
    const readings = page.state.readings.filter((r) => r.kind === kind);
    return ui.page(
      {
        title: LABEL[kind],
        sub: UNIT[kind],
        back: () => page.go(""),
        actions: ui.button("记一次", () => page.go(`k/${kind}/new`), { tone: "accent", icon: "i-plus" }),
      },
      readings.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有记录。")
        : ui.list(...readings.map((r) => ui.row({ title: show(r), sub: [moment(r.at, zone), r.note !== undefined && ` · ${r.note}`] }))),
    );
  };

  const code = (page: Page<State>): ui.View => {
    const { me } = ctx.city.now();
    // Before the device has an identity there is nothing to show.
    if (me === undefined) return ui.page({ title: "身份码", back: () => page.go("") }, ui.empty("还没有身份。"));
    return ui.page(
      { title: "身份码", back: () => page.go("") },
      ui.grid(ui.card({ body: v("qr", { value: me }), foot: v("code", {}, me) })),
      ui.note("给检测室的服务台扫，对方凭它认出你。码里只有你的身份，没有健康数据。"),
    );
  };

  const overview = (page: Page<State>): ui.View => {
    const zone = ctx.clock.zone();
    const latest = (kind: Kind): Reading | undefined => page.state.readings.find((r) => r.kind === kind);
    return ui.page(
      {
        title: "健康",
        sub: "加密存在本机",
        actions: ui.button("身份码", () => page.go("code")),
      },
      ui.stats(
        ...KINDS.map((kind) => {
          const r = latest(kind);
          return ui.stat(r ? show(r) : "—", LABEL[kind]);
        }),
      ),
      ui.list(
        ...KINDS.map((kind) => {
          const r = latest(kind);
          return ui.row({
            title: LABEL[kind],
            sub: r ? `最近 ${moment(r.at, zone)}` : "还没有记录",
            end: ui.icon("i-right"),
            onClick: () => page.go(`k/${kind}`),
          });
        }),
      ),
      ui.section("检测结果", ui.needs("检测室")),
    );
  };

  definePage<State>(ctx, {
    state: { readings: [], draft: undefined },
    load,
    render: (page) => {
      const [first, kind, third] = page.path;
      if (first === "code") return code(page);
      if (first === "k" && isKind(kind)) return third === "new" ? add(page, kind) : history(page, kind);
      return overview(page);
    },
  });
}
