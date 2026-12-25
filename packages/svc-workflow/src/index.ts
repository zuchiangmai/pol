import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { type BoardAction, type BoardSnapshot, description } from "@pol/contract/svc/workflow";
import type {} from "@pol/host";
import type {} from "@pol/svc-city-mcp";
import { type CallContext, isWho, operatedCity, type Provider, provider, SvcFailure, ward } from "@pol/svc-kit";
import type {} from "@pol/svc-venue";
import type { Context } from "cordis";
import { CityBoard } from "./board.ts";
import { openKernel } from "./kernel/index.ts";
import { registerCommissions, transcriptionDriver, translationDriver } from "./replay-service.ts";
import { cleanRequestId, parseRequestId } from "./rules.ts";
import type { CityServices } from "./services.ts";
import { RegistryStore } from "./store.ts";

export { description };
export const name = "workflow";
export const inject = ["svc", "cities", "records", "demos", "venueBoard"];
export interface Config {
  tickMs: number;
}
export const Config = fields<Config>({ tickMs: field.integer(250, 60000, 1500) });
export function workflowProvider(
  city: string,
  allowed: (id: string) => boolean,
  handle: (me: string, command?: { requestId: string; input: BoardAction }) => BoardSnapshot,
  services?: CityServices,
  resident: (id: string) => boolean = allowed,
  readBoardReceipt?: (
    me: string,
    requestId: string,
  ) => { readonly action: string; readonly updatedAt: number; readonly board: BoardSnapshot } | undefined,
): Provider {
  const allow = (asker: string | undefined) => !!asker && asker !== city && allowed(asker);
  const member = (who?: string) => !!who && who !== city && (resident(who) || allowed(who));
  const personal = ward(member, ["resident"]);
  function memberCaller(ctx: CallContext): string {
    if (!ctx.asker || ctx.to !== city || ctx.holder || ctx.cap || !member(ctx.asker)) throw new SvcFailure("deny");
    return ctx.asker;
  }
  function caller(ctx: CallContext) {
    if (!services) throw new SvcFailure("deny");
    return { owner: memberCaller(ctx), services };
  }
  const gate = ward(allow, ["coordinator"]);
  function actor(ctx: CallContext) {
    if (!ctx.asker || ctx.to !== city || ctx.holder || ctx.cap || !allow(ctx.asker))
      throw new SvcFailure("deny", "Only city coordinators can manage this work.");
    return ctx.asker;
  }
  return provider(
    description,
    {
      async directory(_, ctx) {
        return { services: caller(ctx).services.directory() };
      },
      async commission(input, ctx) {
        const { owner, services } = caller(ctx);
        const id = cleanRequestId(input.requestId);
        if (allow(owner) && readBoardReceipt?.(owner, id)) {
          throw new SvcFailure("conflict", "The requestId was already used for another operation.");
        }
        return { receipt: await services.commission(owner, { ...input, requestId: id }, "", () => member(owner)) };
      },
      async progress(input, ctx) {
        const { owner, services } = caller(ctx);
        return { receipts: services.progress(owner, input) };
      },
      async withdraw(input, ctx) {
        const { owner, services } = caller(ctx);
        return { receipt: services.withdraw(owner, input.id) };
      },
      async snapshot(_, ctx) {
        return { board: handle(actor(ctx)) };
      },
      async act({ requestId, ...input }, ctx) {
        const me = actor(ctx);
        const id = cleanRequestId(requestId);
        if (services?.findReceipt(me, id)) {
          throw new SvcFailure("conflict", "The requestId was already used for another operation.");
        }
        return { board: handle(me, { requestId: id, input }) };
      },
      async receipt(input, ctx) {
        const me = memberCaller(ctx);
        const id = parseRequestId(input.requestId);
        if (!id) return { found: false };
        if (allow(me) && readBoardReceipt) {
          const boardHit = readBoardReceipt(me, id);
          if (boardHit) {
            return {
              found: true,
              action: boardHit.action,
              updatedAt: boardHit.updatedAt,
              board: boardHit.board,
            };
          }
        }
        if (services) {
          const subHit = services.findReceipt(me, id);
          if (subHit) {
            return {
              found: true,
              action: "commission",
              updatedAt: Number(subHit.updatedAt),
              receipt: subHit,
            };
          }
        }
        return { found: false };
      },
    },
    member,
    {
      snapshot: gate,
      act: gate,
      directory: personal,
      commission: personal,
      progress: personal,
      withdraw: personal,
      receipt: personal,
    },
  );
}
export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const kernel = openKernel(join(root, "workflow.sqlite"), city);
  const store = new RegistryStore(join(root, "board.sqlite"), city);
  const coordinators = () => Array.from(ctx.cities.state(city).roles.keys()).filter((id) => isWho(ctx, city, id, "coordinator"));
  const board = new CityBoard({
    city,
    kernel,
    store,
    agents: ctx.demos.work,
    roster: ctx.demos.cityRoster,
    assigningEditor: ctx.demos.assigningEditor,
    replay: ctx.venueBoard,
    services: [translationDriver(ctx.venueBoard.translations), transcriptionDriver(ctx.venueBoard.transcriptions)],
    coordinators,
    cityOpen: () => ctx.cities.card()?.closed === undefined,
    now: Date.now,
  });
  const api = workflowProvider(
    city,
    (id) => isWho(ctx, city, id, "coordinator"),
    (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
    board.services,
    (id) => isWho(ctx, city, id, "resident"),
    (me, requestId) => board.receipt(me, requestId),
  );
  ctx.svc.provide(city, api);
  ctx.inject(["tools"], (child) => registerCommissions(child, board.services));
  const log = ctx.logger(name);
  const check = () => void board.tick().catch(() => log.warn("Check the city work queue."));
  const records = ctx.on("records/kept", () => board.changed());
  const files = ctx.on("blobs/stored", () => board.changed());
  const timer = setInterval(check, config.tickMs);
  timer.unref();
  check();
  ctx.effect(
    () => () => {
      clearInterval(timer);
      records();
      files();
      board.close();
    },
    "workflow",
  );
}
