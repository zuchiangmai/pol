import type { AppCommandBus, AppCommandInvokeOptions, AppServices, Source } from "@pol/app-kit";
import { archiveDeliverableCommands } from "@pol-market/archive/commands";
import { postDeliverableCommands } from "@pol-market/post/commands";

export interface PeerBusServices {
  readonly store: AppServices["store"];
  readonly data: AppServices["data"];
  readonly files: AppServices["files"];
  readonly city: AppServices["city"];
  readonly clock: AppServices["clock"];
  readonly "domain.events"?: Source<unknown> | Readonly<Record<string, Source<unknown>>> | undefined;
}

export interface PeerBusOptions {
  readonly fallback?: Partial<AppCommandBus>;
  readonly onInvoke?: (app: string, command: string, args: Readonly<Record<string, unknown>>, options?: AppCommandInvokeOptions) => void;
}

export function createPeerCommandBus(getServices: () => PeerBusServices, options?: PeerBusOptions): AppCommandBus {
  const archivePeer = archiveDeliverableCommands({ getCtx: getServices });
  const postPeer = postDeliverableCommands({ getCtx: getServices });

  const bus: AppCommandBus = {
    async listApps() {
      return options?.fallback?.listApps ? options.fallback.listApps() : [];
    },
    async describeApp(app) {
      return options?.fallback?.describeApp ? options.fallback.describeApp(app) : undefined;
    },
    async invoke(app, command, args = {}, callOptions) {
      options?.onInvoke?.(app, command, args, callOptions);
      if (app === "archive" && Object.hasOwn(archivePeer, command)) {
        const spec = archivePeer[command as keyof typeof archivePeer];
        if (spec.confirm && callOptions?.confirmed !== true) {
          return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Confirmation is required." } };
        }
        return spec.run(args as never);
      }
      if (app === "post" && Object.hasOwn(postPeer, command)) {
        const spec = postPeer[command as keyof typeof postPeer];
        return spec.run(args as never);
      }
      if (options?.fallback?.invoke) {
        return options.fallback.invoke(app, command, args, callOptions);
      }
      return { ok: true, data: {} };
    },
  };
  return Object.assign(bus, {
    [Symbol.for("pol.appSurface")]: ["listApps", "describeApp", "invoke"] as const,
  });
}
