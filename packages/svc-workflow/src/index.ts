import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { type BoardAction, type BoardSnapshot, description } from "@pol/contract/svc/workflow";
import type {} from "@pol/host";
import type {} from "@pol/svc-agent";
import { type CallContext, isWho, operatedCity, provider, SvcFailure, ward } from "@pol/svc-kit";
import type {} from "@pol/svc-venue";
import type { Context } from "cordis";
import { CityBoard } from "./board.ts";
import { openKernel } from "./kernel/index.ts";
import { registerCommissions, translationDriver } from "./replay-service.ts";
import type { CityServices } from "./services.ts";
import { RegistryStore } from "./store.ts";

export { description };
export const name = "workflow";
export const inject = ["svc", "cities", "records", "agent", "venueBoard"];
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
) {
  const allow = (asker: string | undefined) => !!asker && asker !== city && allowed(asker);
  const member = (who?: string) => !!who && who !== city && (resident(who) || allowed(who));
  const personal = ward(member, ["resident"]);
  function caller(ctx: CallContext) {
    if (!services || !ctx.asker || ctx.to !== city || ctx.holder || ctx.cap || !member(ctx.asker)) throw new SvcFailure("deny");
    return { owner: ctx.asker, services };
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
        return { receipt: await services.commission(owner, input, "", () => member(owner)) };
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
        return { board: handle(actor(ctx), { requestId, input }) };
      },
    },
    member,
    { snapshot: gate, act: gate, directory: personal, commission: personal, progress: personal, withdraw: personal },
  );
}
export function apply(ctx: Context, config: Config) {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const kernel = openKernel(join(root, "workflow.sqlite"), city);
  const store = new RegistryStore(join(root, "board.sqlite"), city);
  const coordinators = () => Array.from(ctx.cities.state(city).roles.keys()).filter((id) => isWho(ctx, city, id, "coordinator"));
  const board = new CityBoard({
    city,
    kernel,
    store,
    agents: ctx.agent.work,
    roster: ctx.agent.cityRoster,
    assigningEditor: ctx.agent.assigningEditor,
    replay: ctx.venueBoard,
    services: [translationDriver(ctx.venueBoard.translations)],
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
