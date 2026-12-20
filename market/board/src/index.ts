import { type AppContext, cell, declareTypes, type Grants, refused, type Source } from "@pol/app-kit";
import { actionErrorOf } from "@pol/contract/outcome";
import type { BoardSnapshot } from "@pol/contract/svc/workflow";
import { type BoardCommands, boardCommands } from "./commands.ts";

export const name = "board";
export const inject = { required: ["city", "random"], optional: ["svc.workflow"] } as const;
export const grants: Grants = {};
export const types = declareTypes([]);
export type BoardContext = AppContext<"city" | "random", "svc.workflow">;
export interface BoardState {
  readonly scope: string;
  readonly board?: BoardSnapshot;
  readonly error?: string;
}
interface BoardModel {
  readonly sources: { readonly state: Source<BoardState> };
  readonly commands: BoardCommands;
  disconnect(): void;
}
declare module "cordis" {
  interface Context {
    "model.board": BoardModel;
  }
}

function scopeOf(ctx: BoardContext) {
  const c = ctx.city.now();
  return c.loaded && c.did && c.me && c.holders.coordinator.includes(c.me) ? `${c.did}/${c.me}` : "";
}

export function boardModel(ctx: BoardContext): BoardModel {
  const state = cell<BoardState>({ scope: scopeOf(ctx) });
  let generation = 0;
  let sequence = 0;
  let applied = 0;
  let live = true;
  function disconnect() {
    generation++;
    state.set({ scope: live ? scopeOf(ctx) : "" });
  }
  const commands = boardCommands({
    async execute(action, requestId, cityId) {
      const scope = scopeOf(ctx);
      if (!live || !scope || (cityId && cityId !== ctx.city.now().did)) return refused("forbidden", "Sign in as a coordinator.");
      if (action && ctx.city.now().closed !== undefined) return refused("forbidden", "The city is closed.");
      const service = ctx["svc.workflow"];
      if (!service) {
        state.set({ scope, error: "City Board is offline." });
        return refused("offline", "City Board is offline.");
      }
      const token = generation;
      const current = () => live && generation === token && scope === scopeOf(ctx);
      const serial = ++sequence;
      try {
        const result = action
          ? await service.call("act", {
              ...action,
              requestId: requestId ?? Array.from(ctx.random.bytes(16), (b) => b.toString(16).padStart(2, "0")).join(""),
            })
          : await service.call("snapshot", {});
        if (!current() || `${result.board.city}/${result.board.me}` !== scope)
          return refused("forbidden", "Your access changed. Open City Board again.");
        if (serial > applied) {
          applied = serial;
          state.set({ scope, board: result.board });
        }
        return { ok: true, data: result };
      } catch (error) {
        if (!current()) return refused("forbidden", "Your access changed.");
        if (serial > applied && (!action || actionErrorOf(error).code === "forbidden")) {
          applied = serial;
          state.set({ scope, error: "Couldn’t reach City Board." });
        }
        throw error;
      }
    },
  });
  ctx.effect(() => {
    const off = ctx.city.source.subscribe(() => {
      if (state.getSnapshot().scope !== scopeOf(ctx)) disconnect();
    });
    return () => {
      live = false;
      off();
      disconnect();
    };
  }, "board.identity");
  ctx.on?.("services/changed", (service) => {
    if (service === "workflow") disconnect();
  });
  return { sources: { state }, commands, disconnect };
}

export function apply(ctx: BoardContext): void {
  ctx.provide("model.board", boardModel(ctx));
}
