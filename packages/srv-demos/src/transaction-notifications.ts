import type { DatabaseSync } from "node:sqlite";
import type { SqliteWriteGate } from "./collab.ts";

interface Notification {
  message(): void;
  event(): void;
}

interface Batch {
  notifications: Notification[];
  ready: boolean;
}

const active = new WeakMap<DatabaseSync, Notification[]>();
const deliveries = new WeakMap<DatabaseSync, Batch[]>();

function collect<T>(db: DatabaseSync, notifications: Notification[], work: () => T): T {
  const parent = active.get(db);
  active.set(db, notifications);
  try {
    return work();
  } finally {
    if (parent) active.set(db, parent);
    else active.delete(db);
  }
}

function enqueue(db: DatabaseSync, batch: Batch): void {
  const pending = deliveries.get(db);
  if (pending) pending.push(batch);
  else deliveries.set(db, [batch]);
}

function deliver(db: DatabaseSync, batch: Batch): void {
  batch.ready = true;
  const pending = deliveries.get(db);
  if (!pending || pending[0] !== batch) return;
  while (pending[0]?.ready) {
    const { notifications } = pending[0];
    for (const item of notifications) item.message();
    for (const item of notifications) item.event();
    pending.shift();
  }
  if (!pending.length) deliveries.delete(db);
}

function publish(db: DatabaseSync, notifications: Notification[]): void {
  if (!notifications.length) return;
  const batch = { notifications, ready: true };
  enqueue(db, batch);
  deliver(db, batch);
}

export function notifyAfterCommit(db: DatabaseSync, notification: Notification): void {
  const notifications = active.get(db);
  if (notifications) notifications.push(notification);
  else publish(db, [notification]);
}

export function withSavepointNotifications<T>(db: DatabaseSync, work: () => T): T {
  const parent = active.get(db);
  if (parent) {
    const start = parent.length;
    try {
      return work();
    } catch (error) {
      parent.length = start;
      throw error;
    }
  }
  const notifications: Notification[] = [];
  const result = collect(db, notifications, work);
  publish(db, notifications);
  return result;
}

export async function withQueuedNotifications<T>(db: DatabaseSync, gate: SqliteWriteGate, work: () => T): Promise<T> {
  const batch: Batch = { notifications: [], ready: false };
  let committed = false;
  try {
    const result = await gate(() => {
      const value = collect(db, batch.notifications, work);
      if (batch.notifications.length) enqueue(db, batch);
      return value;
    });
    committed = true;
    return result;
  } finally {
    if (batch.notifications.length) {
      if (!committed) batch.notifications.length = 0;
      deliver(db, batch);
    }
  }
}
