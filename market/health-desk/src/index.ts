// 健康服务台: for a lab's staff. Where the page draws views (packages/ui), the
// desk is V0.2's, handed what desk.ts reads and does: who is staff (the
// city's coordinators, and those a coordinator lets in), the test room's
// places and sessions as records, a submission sealed in the page and handed
// to the person as a record addressed to them. Elsewhere it is the page below:
// a customer shows their identity code (their DID); the staff take them in,
// which keeps a desk/visit item (who, when, a note) on this device only,
// through ctx.data. That page signs no record.

import {
  type AppContext,
  definePage,
  type Grants,
  type Infer,
  local,
  moment,
  newKey,
  PAGE_SERVICES,
  type Page,
  s,
  ui,
  v,
} from "@pol/app-kit";
import { deskOf, Notes, Recent, Results, Sessions, StaffGrants, Stops } from "./desk.ts";

export const name = "health-desk";
export const inject = [...PAGE_SERVICES, "data"] as const;
export const grants: Grants = {
  keys: { types: [StaffGrants.type, Sessions.type, Stops.type, Results.type] },
  data: { read: ["desk/visit", Notes.type, Recent.type], write: ["desk/visit", Notes.type, Recent.type] },
};

const VisitValue = s.object({ who: s.text(500), at: s.int(), note: s.optional(s.string(2000)) });
export type Visit = Infer<typeof VisitValue>;
export const Visits = local("desk/visit", VisitValue);

type Ctx = AppContext<(typeof inject)[number]>;

interface State {
  /** Newest first. */
  visits: { key: string; value: Visit }[];
  code: string;
  /** The note being written, and the visit it is for. */
  note: { for: string; text: string } | undefined;
  result: { item: string; value: string };
}

export function apply(ctx: Ctx): void {
  ctx.slots.show("health-desk", deskOf(ctx));

  const load = async (page: Page<State>): Promise<void> => {
    const kept = await Visits.list(ctx.data);
    page.set({ visits: kept.filter((x) => x.value.who.startsWith("did:")).sort((a, b) => b.value.at - a.value.at) });
  };

  const takeIn = (page: Page<State>): void => {
    const who = page.state.code.trim();
    if (!who.startsWith("did:")) return;
    page.run(async () => {
      const at = ctx.clock.now();
      const key = newKey(at, who);
      await Visits.put(ctx.data, key, { who, at });
      page.set({ code: "", result: { item: "", value: "" } });
      page.go(`v/${key}`);
      await load(page);
    });
  };

  const visit = (page: Page<State>, key: string): ui.View => {
    const found = page.state.visits.find((x) => x.key === key)?.value;
    if (!found) return ui.page({ title: "来访", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : "没有这次来访。"));
    const note = page.state.note?.for === key ? page.state.note.text : (found.note ?? "");
    const { result } = page.state;
    const text = note.trim();
    return ui.page(
      { title: "来访", sub: moment(found.at, ctx.clock.zone()), back: () => page.go("") },
      ui.facts(["顾客", ui.who(found.who)], ["身份码", v("code", {}, found.who)]),
      ui.form(
        ui.field(
          "备注",
          ui.textarea(note, (value) => page.set({ note: { for: key, text: value } })),
          "只留在本机",
        ),
        ui.actions(
          ui.button(
            "保存",
            () =>
              page.run(async () => {
                await Visits.put(ctx.data, key, { who: found.who, at: found.at, ...(text === "" ? {} : { note: text }) });
                page.set({ note: undefined });
                await load(page);
              }),
            { tone: "accent", disabled: page.busy || text === (found.note ?? "") },
          ),
        ),
      ),
      ui.section(
        "检测结果",
        ui.form(
          ui.field(
            "项目",
            ui.input(result.item, (item) => page.set({ result: { ...result, item } })),
          ),
          ui.field(
            "数值",
            ui.input(result.value, (value) => page.set({ result: { ...result, value } })),
          ),
          ui.needs("检测室"),
          ui.actions(ui.button("发送结果", () => {}, { disabled: true })),
        ),
      ),
    );
  };

  const desk = (page: Page<State>): ui.View => {
    const zone = ctx.clock.zone();
    const code = page.state.code.trim();
    const { visits } = page.state;
    return ui.page(
      { title: "健康服务台", sub: "来访记录只在本机" },
      ui.form(
        ui.field(
          "身份码",
          ui.input(page.state.code, (value) => page.set({ code: value }), { placeholder: "did:…" }),
          code !== "" && !code.startsWith("did:") ? "身份码以 did: 开头" : "粘贴顾客出示的身份码",
        ),
        ui.actions(ui.button("受理", () => takeIn(page), { tone: "accent", disabled: page.busy || !code.startsWith("did:") })),
      ),
      ui.note("用摄像头扫码，要等设备能力。"),
      ui.section(
        "最近来访",
        visits.length === 0
          ? ui.empty(page.busy ? "正在读取…" : "还没有来访。")
          : ui.list(
              ...visits.map((x) =>
                ui.row({
                  title: ui.who(x.value.who),
                  sub: [moment(x.value.at, zone), x.value.note !== undefined && ` · ${x.value.note}`],
                  onClick: () => page.go(`v/${x.key}`),
                }),
              ),
            ),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { visits: [], code: "", note: undefined, result: { item: "", value: "" } },
    load,
    render: (page) => (page.path[0] === "v" && page.path[1] ? visit(page, page.path[1]) : desk(page)),
  });
}
