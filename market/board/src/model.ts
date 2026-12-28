import {
  type ActionOutcome,
  type AppContext,
  cell,
  classifyServiceFailure,
  clockNow,
  createOutboxIdempotencyStore,
  createReliableOutbox,
  createServiceClient,
  DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE,
  hashCommandInput,
  type IdempotencyStore,
  isServiceScopeChangedError,
  type OutboxEntry,
  type OutboxReceiptLookupResult,
  type OutboxReconcileHandlers,
  refused,
  ServiceClientError,
  type ServiceReadinessState,
  ServiceScopeChangedError,
  type Source,
} from "@pol/app-kit";
import { actionErrorOf } from "@pol/contract/outcome";
import type { BoardAction, BoardSnapshot } from "@pol/contract/svc/workflow";
import type { ValueMap } from "@pol/zu";
import { type BoardAgentOps, type BoardCommands, boardCommands } from "./commands.ts";

export type BoardContext = AppContext<"city" | "random", "svc.workflow" | "svc.demos" | "domain.services" | "data" | "clock">;
export interface BoardState {
  readonly scope: string;
  readonly board?: BoardSnapshot;
  readonly readiness?: ServiceReadinessState;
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

type BoardOutboxMeta = {
  readonly actionJson: string;
};

interface ActValue {
  readonly readBoard: () => BoardSnapshot;
}

interface UnackedRecovery {
  readonly scope: string;
  readonly payloadHash: string;
  readonly board: BoardSnapshot;
}

function isBoardOutboxMeta(value: ValueMap): value is BoardOutboxMeta {
  return typeof value.actionJson === "string" && value.actionJson.length > 0;
}

function isRetryablePendingDelivery(delivery: string): boolean {
  return delivery === "unknown" || delivery === "unsent";
}

function isPermanentResendRejection(error: unknown): boolean {
  if (isServiceScopeChangedError(error)) return false;
  const classified = classifyServiceFailure(error, { dispatched: true });
  return (
    classified.definiteRejection &&
    classified.kind !== "rate_limited" &&
    classified.kind !== "auth_expired" &&
    classified.kind !== "preflight_offline"
  );
}

function isCoordinator(ctx: BoardContext): boolean {
  const city = ctx.city as BoardContext["city"] | undefined;
  const c = city?.now();
  return Boolean(c?.loaded && c.did && c.me && c.holders.coordinator.includes(c.me));
}

function scopeOf(ctx: BoardContext): string {
  const city = ctx.city as BoardContext["city"] | undefined;
  const c = city?.now();
  return c?.loaded && c.did && c.me && c.holders.coordinator.includes(c.me) ? `${c.did}/${c.me}` : "";
}

function emptyState(scope: string, readiness: ServiceReadinessState): BoardState {
  if (!scope) return { scope: "" };
  return readiness === "ready" ? { scope } : { scope, readiness };
}

function putBounded<K, V>(map: Map<K, V>, key: K, value: V, maxItems: number): void {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxItems) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, value);
}

export function boardModel(ctx: BoardContext): BoardModel {
  const workflowClient = createServiceClient(ctx, "svc.workflow", {
    requiresAuth: true,
    hasPermission: () => isCoordinator(ctx),
    scopeOf: () => scopeOf(ctx),
  });
  const agentClient = createServiceClient(ctx, "svc.demos", {
    requiresAuth: true,
    hasPermission: () => isCoordinator(ctx),
    scopeOf: () => scopeOf(ctx),
  });
  const outbox = createReliableOutbox<BoardOutboxMeta>(ctx, {
    storeType: "board/outbox",
    isMeta: isBoardOutboxMeta,
    activeScopeOf: () => scopeOf(ctx),
  });
  const backingIdemStore = createOutboxIdempotencyStore(ctx, {
    storeType: "board/idempotency",
    scopeOf: () => scopeOf(ctx),
  });
  const idempotencyStore: IdempotencyStore = {
    async get(app, command, key) {
      if (!scopeOf(ctx)) return undefined;
      return backingIdemStore.get(app, command, key);
    },
    async set(record) {
      if (!scopeOf(ctx)) return;
      await backingIdemStore.set(record);
    },
  };

  let prevScope = scopeOf(ctx);
  let prevReadiness = workflowClient.status().readiness;
  const state = cell<BoardState>(emptyState(prevScope, prevReadiness));
  let generation = 0;
  let sequence = 0;
  let applied = 0;
  let live = true;
  let inFlightSnapshot:
    | {
        readonly scope: string;
        readonly token: number;
        readonly serial: number;
        readonly promise: Promise<ActionOutcome<{ board: BoardSnapshot }>>;
      }
    | undefined;
  const cachedRecoveredBoards = new Map<string, BoardSnapshot>();
  const unackedRecovered = new Map<string, UnackedRecovery>();

  function clearUnackedForScope(targetScope: string): void {
    for (const [k, v] of [...unackedRecovered.entries()]) {
      if (v.scope === targetScope) unackedRecovered.delete(k);
    }
  }

  function clearScopeCaches(keepScope?: string): void {
    if (!keepScope) {
      cachedRecoveredBoards.clear();
      unackedRecovered.clear();
      return;
    }
    const prefix = `${keepScope}\0`;
    for (const k of [...cachedRecoveredBoards.keys()]) {
      if (!k.startsWith(prefix)) cachedRecoveredBoards.delete(k);
    }
    for (const [k, v] of [...unackedRecovered.entries()]) {
      if (v.scope !== keepScope) unackedRecovered.delete(k);
    }
  }

  function disconnect(): void {
    generation++;
    inFlightSnapshot = undefined;
    const activeScope = live ? scopeOf(ctx) : "";
    const readiness = workflowClient.status().readiness;
    clearScopeCaches(activeScope || undefined);
    state.set(emptyState(activeScope, readiness));
  }

  function handlersFor(targetScope: string): OutboxReconcileHandlers<ActValue, BoardOutboxMeta> {
    return {
      async lookupReceipt(entry: OutboxEntry<BoardOutboxMeta>): Promise<OutboxReceiptLookupResult<ActValue>> {
        let hit: Awaited<ReturnType<typeof workflowClient.call<"receipt">>>;
        try {
          hit = await workflowClient.call("receipt", { requestId: entry.requestId });
        } catch (err) {
          if (isServiceScopeChangedError(err)) throw err;
          const classified = classifyServiceFailure(err, { dispatched: true });
          if (classified.word === "none" || classified.word === "bad") {
            return { found: false };
          }
          throw err;
        }
        if (!hit.found) return { found: false };
        const board = hit.board ?? (await workflowClient.call("snapshot", {})).board;
        if (`${board.city}/${board.me}` !== targetScope) {
          throw new ServiceScopeChangedError(targetScope, `${board.city}/${board.me}`, true);
        }
        putBounded(cachedRecoveredBoards, `${targetScope}\0${entry.requestId}`, board, DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE);
        return {
          found: true,
          receipt: { action: hit.action ?? "", updatedAt: hit.updatedAt ?? 0 },
          value: { readBoard: () => board },
        };
      },
      async resend(durableRequestId: string, entry: OutboxEntry<BoardOutboxMeta>): Promise<ActValue> {
        if (ctx.city.now().closed !== undefined) {
          throw new ServiceClientError({
            kind: "forbidden",
            word: "closed",
            status: 403,
            service: "workflow",
            call: "act",
            message: "The city is closed.",
            dispatched: false,
          });
        }
        const savedAction = JSON.parse(entry.meta.actionJson) as BoardAction;
        const res = await workflowClient.call("act", { ...savedAction, requestId: durableRequestId });
        if (`${res.board.city}/${res.board.me}` !== targetScope) {
          throw new ServiceScopeChangedError(targetScope, `${res.board.city}/${res.board.me}`, true);
        }
        const board = res.board;
        putBounded(cachedRecoveredBoards, `${targetScope}\0${durableRequestId}`, board, DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE);
        return { readBoard: () => board };
      },
    };
  }

  async function callAgent<T>(write: boolean, runCall: () => Promise<T>, cityId?: string): Promise<ActionOutcome<T>> {
    const scope = scopeOf(ctx);
    if (!live || !scope || (cityId && cityId !== ctx.city.now().did)) {
      return refused("forbidden", "Sign in as a coordinator.");
    }
    if (write && ctx.city.now().closed !== undefined) {
      return refused("forbidden", "The city is closed.");
    }
    const status = agentClient.status();
    if (!status.ready) {
      if (status.readiness === "auth_expired" || status.readiness === "forbidden") {
        return refused("forbidden", "Sign in as a coordinator.");
      }
      if (status.readiness === "not_found") {
        return refused("not_found", status.message || "Agent service is unavailable.");
      }
      return refused(status.readiness === "offline" ? "offline" : "unavailable", "Agent service is unavailable.");
    }
    try {
      const data = await runCall();
      if (!live || scope !== scopeOf(ctx)) {
        return refused("forbidden", "Your access changed.");
      }
      return { ok: true, data };
    } catch (error) {
      if (!live || isServiceScopeChangedError(error)) {
        return refused("forbidden", "Your access changed.");
      }
      throw error;
    }
  }

  const cityDid = () => ctx.city.now().did;
  const agentOps: BoardAgentOps = {
    listSkills: (bot) => callAgent(false, () => agentClient.call("skills-list", { bot, owner: cityDid() })),
    changeSkill: (bot, payload) =>
      callAgent(true, () =>
        payload.action === "delete"
          ? agentClient.call("skills-remove", {
              bot,
              owner: cityDid(),
              slug: payload.slug,
              revision: payload.revision,
            })
          : agentClient.call("skills-save", {
              bot,
              owner: cityDid(),
              slug: payload.slug,
              revision: payload.revision,
              ...(payload.action === "restore" ? { restore: true } : {}),
              ...(payload.name !== undefined ? { name: payload.name } : {}),
              ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
              ...(payload.steps !== undefined ? { steps: [...payload.steps] } : {}),
            }),
      ),
    listMemories: (bot) => callAgent(false, () => agentClient.call("memory-list", { bot, owner: cityDid(), notesOnly: true })),
    saveMemory: (bot, payload) =>
      callAgent(true, () =>
        agentClient.call("memory-save", {
          bot,
          owner: cityDid(),
          ...(payload.id !== undefined ? { id: payload.id } : {}),
          ...(payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : {}),
          ...(payload.topic !== undefined ? { topic: payload.topic } : {}),
          text: payload.text,
        }),
      ),
    deleteMemory: (bot, payload) =>
      callAgent(true, () =>
        agentClient.call("memory-remove", {
          bot,
          owner: cityDid(),
          id: payload.id,
          expectedUpdatedAt: payload.expectedUpdatedAt,
        }),
      ),
    listPasses: (cityId, bot) =>
      callAgent(
        false,
        async () => {
          const res = await agentClient.call("devices-grants", {
            owner: cityId,
            ...(bot !== undefined ? { bot } : {}),
          });
          return {
            passes: res.grants
              .filter((g) => g.source === "cap_grant")
              .map((g) => ({
                bot: g.botId,
                key: g.key ?? `demos-bot-${g.botId}`,
                who: g.agentDid,
                cap: g.cap ?? "",
                can: [...g.can],
                ...(g.end !== undefined ? { end: g.end } : {}),
                active: g.active,
                createdAt: g.createdAt,
                updatedAt: g.updatedAt,
              })),
          };
        },
        cityId,
      ),
    grantPass: (payload) =>
      callAgent(true, async () => {
        const res = await agentClient.call("bots-save", {
          owner: cityDid(),
          bot: payload.bot,
          grantedScopes: [...payload.can],
        });
        const g = res.grant;
        return {
          pass: {
            bot: g?.botId ?? res.bot.botId,
            key: g?.key ?? `demos-bot-${payload.bot}`,
            who: g?.agentDid ?? res.bot.agentDid,
            cap: g?.cap ?? "",
            can: [...(g?.can ?? res.grantedScopes ?? payload.can)],
            ...(g?.end !== undefined ? { end: g.end } : {}),
            active: g?.active ?? true,
            createdAt: g?.createdAt ?? res.bot.updatedAt,
            updatedAt: g?.updatedAt ?? res.bot.updatedAt,
          },
        };
      }),
    revokePass: (payload) =>
      callAgent(true, () =>
        agentClient.call("devices-revoke", {
          owner: cityDid(),
          bot: payload.bot,
        }),
      ),
  };

  const commands = boardCommands({
    idempotencyStore,
    now: () => clockNow(ctx.clock),
    agent: agentOps,
    async execute(action, requestId, cityId) {
      const scope = scopeOf(ctx);
      if (!live || !scope || (cityId && cityId !== ctx.city.now().did)) {
        return refused("forbidden", "Sign in as a coordinator.");
      }
      if (action && ctx.city.now().closed !== undefined) {
        return refused("forbidden", "The city is closed.");
      }
      const status = workflowClient.status();
      if (!status.ready) {
        if (status.readiness === "auth_expired" || status.readiness === "forbidden") {
          return refused("forbidden", "Sign in as a coordinator.");
        }
        if (status.readiness === "not_found") {
          return refused("not_found", status.message || "Couldn’t open City Board. Try again.");
        }
        return refused(status.readiness === "offline" ? "offline" : "unavailable", "Couldn’t open City Board. Try again.");
      }

      if (!action) {
        if (inFlightSnapshot && inFlightSnapshot.scope === scope && inFlightSnapshot.token === generation) {
          return inFlightSnapshot.promise;
        }
        const token = generation;
        const current = (): boolean => live && generation === token && scope === scopeOf(ctx);
        const serial = ++sequence;
        const promise = (async (): Promise<ActionOutcome<{ board: BoardSnapshot }>> => {
          try {
            const result = await workflowClient.call("snapshot", {});
            if (!current() || `${result.board.city}/${result.board.me}` !== scope) {
              return refused("forbidden", "Your access changed. Open City Board again.");
            }
            clearUnackedForScope(scope);
            if (serial > applied) {
              applied = serial;
              state.set({ scope, board: result.board });
            }
            return { ok: true, data: result };
          } catch (error) {
            if (!current() || isServiceScopeChangedError(error)) {
              return refused("forbidden", "Your access changed.");
            }
            if (serial > applied) {
              applied = serial;
              const readiness = workflowClient.status().readiness;
              state.set({
                scope,
                ...(readiness !== "ready" ? { readiness } : {}),
                error: "Couldn’t open City Board. Try again.",
              });
            }
            throw error;
          } finally {
            if (inFlightSnapshot?.serial === serial) {
              inFlightSnapshot = undefined;
            }
          }
        })();
        inFlightSnapshot = { scope, token, serial, promise };
        return promise;
      }

      const token = generation;
      const current = (): boolean => live && generation === token && scope === scopeOf(ctx);
      const serial = ++sequence;
      const payloadHash = hashCommandInput(action);
      const explicitKey = requestId && requestId.trim() !== "" ? requestId.trim() : undefined;

      try {
        await outbox.loadScope(scope);
        if (!current()) return refused("forbidden", "Your access changed.");

        let boardResult: BoardSnapshot | undefined;

        if (!explicitKey) {
          const pendingUnknown = outbox
            .entries(scope)
            .find((entry) => isRetryablePendingDelivery(entry.delivery) && entry.payloadHash === payloadHash);
          if (pendingUnknown) {
            const reconciled = await outbox.retry(scope, pendingUnknown.requestId, handlersFor(scope));
            if (!current()) return refused("forbidden", "Your access changed.");
            if (reconciled.error !== undefined && reconciled.status !== "accepted") {
              if (reconciled.resent && isPermanentResendRejection(reconciled.error)) {
                await outbox.dismiss(scope, pendingUnknown.requestId);
              }
              throw reconciled.error;
            }
            if (reconciled.status === "accepted") {
              const cacheKey = `${scope}\0${pendingUnknown.requestId}`;
              unackedRecovered.delete(cacheKey);
              boardResult = reconciled.value
                ? reconciled.value.readBoard()
                : (cachedRecoveredBoards.get(cacheKey) ?? (await workflowClient.call("snapshot", {})).board);
            }
          } else {
            for (const [ackKey, item] of unackedRecovered) {
              if (item.scope === scope && item.payloadHash === payloadHash) {
                unackedRecovered.delete(ackKey);
                boardResult = item.board;
                break;
              }
            }
          }
        } else {
          const existingByKey = outbox.getEntry(scope, explicitKey);
          if (existingByKey && existingByKey.payloadHash !== payloadHash) {
            return refused("conflict", "Idempotency key already used with different input.");
          }
          if (existingByKey && isRetryablePendingDelivery(existingByKey.delivery)) {
            const reconciled = await outbox.retry(scope, explicitKey, handlersFor(scope));
            if (!current()) return refused("forbidden", "Your access changed.");
            if (reconciled.error !== undefined && reconciled.status !== "accepted") {
              if (reconciled.resent && isPermanentResendRejection(reconciled.error)) {
                await outbox.dismiss(scope, explicitKey);
              }
              throw reconciled.error;
            }
            if (reconciled.status === "accepted") {
              const cacheKey = `${scope}\0${explicitKey}`;
              unackedRecovered.delete(cacheKey);
              boardResult = reconciled.value
                ? reconciled.value.readBoard()
                : (cachedRecoveredBoards.get(cacheKey) ?? (await workflowClient.call("snapshot", {})).board);
            }
          }
        }

        if (!boardResult) {
          const submitted = await outbox.submit<ActValue>({
            scope,
            ...(explicitKey !== undefined ? { requestId: explicitKey } : {}),
            dedupeSlot: payloadHash,
            operation: `board.${action.action}`,
            idempotent: true,
            payload: action,
            meta: { actionJson: JSON.stringify(action) },
            send: async (durableRequestId) => {
              const res = await workflowClient.call("act", {
                ...action,
                requestId: durableRequestId,
              });
              const board = res.board;
              putBounded(cachedRecoveredBoards, `${scope}\0${durableRequestId}`, board, DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE);
              return { readBoard: () => board };
            },
          });
          const cacheKey = `${scope}\0${submitted.requestId}`;
          unackedRecovered.delete(cacheKey);
          boardResult = submitted.value
            ? submitted.value.readBoard()
            : (cachedRecoveredBoards.get(cacheKey) ?? (await workflowClient.call("snapshot", {})).board);
        }

        if (!current() || `${boardResult.city}/${boardResult.me}` !== scope) {
          return refused("forbidden", "Your access changed. Open City Board again.");
        }
        clearUnackedForScope(scope);
        if (serial > applied) {
          applied = serial;
          state.set({ scope, board: boardResult });
        }
        return { ok: true, data: { board: boardResult } };
      } catch (error) {
        if (!current() || isServiceScopeChangedError(error)) {
          return refused("forbidden", "Your access changed.");
        }
        if (serial > applied && actionErrorOf(error).code === "forbidden") {
          applied = serial;
          const readiness = workflowClient.status().readiness;
          state.set({
            scope,
            ...(readiness !== "ready" ? { readiness } : {}),
            error: "Couldn’t open City Board. Try again.",
          });
        }
        throw error;
      }
    },
  });

  async function reconcileAndMaybeLoad(targetScope: string, loadSnapshot: boolean): Promise<void> {
    const token = generation;
    const stillActive = (): boolean => live && generation === token && scopeOf(ctx) === targetScope && workflowClient.status().ready;
    if (!stillActive()) return;

    let appliedFromOutbox = false;
    if (ctx.data || outbox.entries(targetScope).length > 0) {
      try {
        await outbox.loadScope(targetScope);
        if (!stillActive()) return;
        const unknownBefore = new Map<string, OutboxEntry<BoardOutboxMeta>>();
        for (const entry of outbox.entries(targetScope)) {
          if (isRetryablePendingDelivery(entry.delivery)) unknownBefore.set(entry.requestId, entry);
        }
        if (unknownBefore.size > 0) {
          const outcomes = await outbox.reconcile<ActValue>(targetScope, handlersFor(targetScope));
          if (!stillActive()) return;
          for (const outcome of outcomes) {
            const prior = unknownBefore.get(outcome.requestId);
            if (outcome.status === "accepted" && outcome.value && prior) {
              const board = outcome.value.readBoard();
              if (`${board.city}/${board.me}` === targetScope) {
                putBounded(
                  unackedRecovered,
                  `${targetScope}\0${outcome.requestId}`,
                  { scope: targetScope, payloadHash: prior.payloadHash, board },
                  DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE,
                );
                const serial = ++sequence;
                if (serial > applied) {
                  applied = serial;
                  state.set({ scope: targetScope, board });
                  appliedFromOutbox = true;
                }
              }
            } else if (outcome.resent && outcome.error !== undefined && isPermanentResendRejection(outcome.error)) {
              await outbox.dismiss(targetScope, outcome.requestId);
            }
          }
        }
      } catch {}
    }

    if (loadSnapshot && !appliedFromOutbox && stillActive() && state.getSnapshot().board === undefined) {
      const cityId = targetScope.split("/")[0] ?? "";
      void commands.snapshot.run({ cityId }).catch(() => undefined);
    }
  }

  ctx.effect(() => {
    void (ctx.clock?.pause ? ctx.clock.pause(0) : Promise.resolve()).then(() => {
      if (!live) return;
      const activeScope = scopeOf(ctx);
      if (activeScope && workflowClient.status().ready) {
        void reconcileAndMaybeLoad(activeScope, false);
      }
    });

    const off = workflowClient.source.subscribe(() => {
      if (!live) return;
      const status = workflowClient.status();
      const nextScope = scopeOf(ctx);
      const nextReadiness = status.readiness;
      if (nextScope !== prevScope) {
        prevScope = nextScope;
        prevReadiness = nextReadiness;
        disconnect();
        if (nextScope && nextReadiness === "ready") {
          void reconcileAndMaybeLoad(nextScope, false);
        }
        return;
      }
      if (nextReadiness !== prevReadiness) {
        const becameReady = nextReadiness === "ready";
        prevReadiness = nextReadiness;
        if (!becameReady) {
          disconnect();
        } else if (nextScope) {
          state.set({ scope: nextScope });
          void reconcileAndMaybeLoad(nextScope, true);
        }
      }
    });

    return () => {
      live = false;
      off();
      workflowClient.dispose();
      agentClient.dispose();
      disconnect();
    };
  }, "board.lifecycle");

  return { sources: { state }, commands, disconnect };
}
