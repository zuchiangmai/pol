import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { Seq, Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { runAsWorker } from "synckit";
import { createControl } from "./pi-control.ts";

async function open(path: string) {
  const storage: Storage = await openNodeSqliteStorage(path);
  try {
    const control = await createControl(
      new Proxy(storage, {
        get(target, method) {
          if (method === "close") return async () => {};
          const value = Reflect.get(target, method);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    );
    return { storage, control, users: 1 };
  } catch (error) {
    await storage.close(ctx);
    throw error;
  }
}

const stores = new Map<string, Awaited<ReturnType<typeof open>>>();

runAsWorker(async (key: string, method: string, args: unknown[]) => {
  const current = stores.get(key);
  if (method === "open") {
    if (current) current.users++;
    else stores.set(key, await open(String(args[0])));
    return;
  }
  if (!current) throw new Error("Pi storage is closed.");
  const { storage, control } = current;
  if (method === "close") {
    if (--current.users > 0) return;
    stores.delete(key);
    try {
      await control.close();
    } finally {
      await storage.close(ctx);
    }
    return;
  }
  if (method === "control") {
    const [operation, ...params] = args;
    return Reflect.apply(Reflect.get(control, String(operation)), control, params);
  }
  if (method === "commit") {
    const seqs: Seq[] = [];
    const result = await storage.commit(
      args[0] as Parameters<Storage["commit"]>[0],
      (i, seq) => {
        seqs[i] = seq;
      },
      ctx,
    );
    return { result, seqs };
  }
  return Reflect.apply(Reflect.get(storage, method), storage, [...args, ctx]);
});
