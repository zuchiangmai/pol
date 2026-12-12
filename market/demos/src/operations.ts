import { type ActionOutcome, type AppServices, hashCommandInput } from "@pol/app-kit";

export const LOCAL_RECEIPTS_STORE_TYPE = "demos/local-receipts";

export function reviewWrite(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "outcome_unknown",
      retryable: false,
      messageKey: "Check the destination before trying again.",
    },
  };
}

export function writeConflict(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "conflict", retryable: false, messageKey: "The content has changed. Review the updated request." },
  };
}

interface WriteContext {
  readonly key: string;
  readonly at: number;
  readonly recovering: boolean;
}

interface DeviceWrite<T> {
  readonly data: AppServices["data"];
  readonly now: number;
  readonly identity: Record<string, unknown>;
  readonly content: Record<string, unknown>;
  readonly run: (context: WriteContext) => Promise<ActionOutcome<T>>;
  readonly replay: (keys: readonly string[]) => ActionOutcome<T>;
  readonly keys: (value: T) => readonly string[];
}

const running = new WeakMap<AppServices["data"], Map<string, Promise<void>>>();

export async function runDeviceWrite<T>(input: DeviceWrite<T>): Promise<ActionOutcome<T>> {
  const { data } = input;
  const key = `operation.${hashCommandInput(input.identity)}`;
  const digest = hashCommandInput(input.content);
  const active = running.get(data) ?? new Map<string, Promise<void>>();
  running.set(data, active);
  while (active.has(key)) await active.get(key);
  let release = () => {};
  active.set(
    key,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    const old = (await data.read(LOCAL_RECEIPTS_STORE_TYPE)).find((row) => row.key === key)?.value;
    if (old && old.digest !== digest) return writeConflict();
    if (old?.confirmed === true) {
      const keys = Array.isArray(old.keys) ? old.keys.filter((entry): entry is string => typeof entry === "string" && !!entry) : [];
      return keys.length ? input.replay(keys) : reviewWrite();
    }
    const at = old ? Number(old.at) : input.now;
    if (!old) await data.write(LOCAL_RECEIPTS_STORE_TYPE, key, { digest, at });
    const result = await input.run({ key, at, recovering: !!old });
    if (result.ok) await data.write(LOCAL_RECEIPTS_STORE_TYPE, key, { digest, at, confirmed: true, keys: [...input.keys(result.data)] });
    else if (!old && result.error.code !== "outcome_unknown") await data.remove(LOCAL_RECEIPTS_STORE_TYPE, key);
    return result;
  } catch {
    return reviewWrite();
  } finally {
    active.delete(key);
    release();
  }
}
