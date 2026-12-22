import type { AppServices } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { LIBRARY_KEY_PREFIX, libraryItems, libraryKey, readStars } from "./library.ts";
import { isPlainRecord } from "./model.ts";
import { LOCAL_RECEIPTS_STORE_TYPE } from "./operations.ts";
import {
  DELETED_TASKS_STORE_TYPE,
  HISTORY_VERSION,
  MEMORIES_STORE_TYPE,
  parseStoredTask,
  ROUTINES_STORE_TYPE,
  TASKS_STORE_TYPE,
} from "./storage.ts";

type Rows = readonly { key: string; value: ValueMap }[];

export function currentHistory(value: ValueMap, cityDid: string): boolean {
  return value.historyVersion === HISTORY_VERSION && value.cityDid === cityDid;
}

function delivered(value: Record<string, unknown>): boolean {
  return (
    value.state === "sent" ||
    value.state === "partial" ||
    value.status === "sent" ||
    value.status === "partial" ||
    (typeof value.sent === "number" && value.sent > 0)
  );
}

function sent(value: ValueMap): boolean {
  return (
    value.submitted === true ||
    delivered(value) ||
    (Array.isArray(value.outcomes) && value.outcomes.some((o) => isPlainRecord(o) && delivered(o)))
  );
}

export async function clearPreviousHistory(input: {
  data: AppServices["data"];
  cityDid: string;
  me: string;
  active: () => boolean;
  taskRows: Rows;
  deletedRows: Rows;
  routineRows: Rows;
  localReceiptRows: Rows;
  memRows: Rows;
  connectorRows: Rows;
}) {
  const { data, cityDid, me, active, taskRows, deletedRows, routineRows, localReceiptRows, memRows } = input;
  const elsewhere = (v: ValueMap) =>
    v.cityDid !== undefined ? v.cityDid !== cityDid : v.scope === "city" && !!v.owner && v.owner !== cityDid;
  const foreignJobs = new Set(taskRows.filter((r) => elsewhere(r.value)).map(({ key, value }) => value.job ?? key));
  const work: Promise<void>[] = [];
  const stars = new Map<string, readonly string[]>();
  for (const { key, value } of input.connectorRows) {
    if (key.startsWith(LIBRARY_KEY_PREFIX)) stars.set(key, readStars(value.items));
  }
  if (stars.size && taskRows.some((row) => row.value.historyVersion === undefined && row.value.owner === me && !elsewhere(row.value))) {
    const refs = new Map<string, { retired: Set<string>; kept: Set<string> }>();
    for (const row of taskRows) {
      if (elsewhere(row.value) || row.value.owner !== me) continue;
      const task = parseStoredTask(row.key, row.value, cityDid);
      if (!task) continue;
      const key = libraryKey(cityDid, me, task.bot);
      if (!stars.has(key)) continue;
      const entry = refs.get(key) ?? { retired: new Set<string>(), kept: new Set<string>() };
      const ids = row.value.historyVersion === undefined ? entry.retired : entry.kept;
      for (const item of libraryItems([task], task.bot)) ids.add(item.id);
      refs.set(key, entry);
    }
    for (const { key, value } of input.connectorRows) {
      const entry = refs.get(key);
      const items = stars.get(key);
      if (!entry || !items) continue;
      const next = items.filter((id) => !entry.retired.has(id) || entry.kept.has(id));
      if (next.length === items.length) continue;
      stars.set(key, next);
      work.push(data.write("demos/connectors", key, { ...value, items: next }));
    }
  }
  for (const [type, rows] of [
    [TASKS_STORE_TYPE, taskRows],
    [DELETED_TASKS_STORE_TYPE, deletedRows],
    [ROUTINES_STORE_TYPE, routineRows],
    [MEMORIES_STORE_TYPE, memRows],
  ] as const) {
    for (const { key, value } of rows) {
      if (value.historyVersion !== undefined || elsewhere(value)) continue;
      if (type === MEMORIES_STORE_TYPE && value.owner !== cityDid) continue;
      if (type === DELETED_TASKS_STORE_TYPE && foreignJobs.has(value.job ?? key)) continue;
      work.push(data.remove(type, key));
    }
  }
  const previous = new Map<string, string[]>();
  const protectedDrafts = new Set<string>();
  for (const { key, value } of localReceiptRows) {
    if (
      key.startsWith("operation.") ||
      (typeof value.requestId === "string" &&
        typeof value.scope === "string" &&
        typeof value.operation === "string" &&
        typeof value.payloadHash === "string" &&
        typeof value.delivery === "string")
    )
      continue;
    const direct = value.target === "post_draft";
    const ids =
      direct && Array.isArray(value.targetKeys)
        ? value.targetKeys.filter((id): id is string => typeof id === "string" && !!id && !id.startsWith("recap-"))
        : [];
    if (value.historyVersion !== undefined || elsewhere(value) || foreignJobs.has(value.job ?? key) || (direct && value.by !== me)) {
      for (const id of ids) protectedDrafts.add(id);
      continue;
    }
    if (ids.length && typeof value.job === "string" && value.job && typeof value.deliverableId === "string" && value.deliverableId)
      previous.set(key, ids);
    else work.push(data.remove(LOCAL_RECEIPTS_STORE_TYPE, key));
  }
  await Promise.allSettled(work);
  if (!previous.size || !active()) return stars;
  const drafts = await data.read("post/draft").catch(() => undefined);
  if (!drafts || !active()) return stars;
  const unsent = new Set(
    drafts
      .filter(({ key, value }) => value.id === key && !elsewhere(value) && !protectedDrafts.has(key) && !sent(value))
      .map((row) => row.key),
  );
  await Promise.allSettled(
    [...previous].map(async ([key, ids]) => {
      for (const id of ids) {
        if (!active()) return;
        if (unsent.has(id)) await data.remove("post/draft", id);
      }
      if (active()) await data.remove(LOCAL_RECEIPTS_STORE_TYPE, key);
    }),
  );
  return stars;
}
