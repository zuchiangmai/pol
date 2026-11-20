// 活动's model on a test device, driven as its interface plugin drives it: the
// snapshot its source holds, one event of it, and the model once its first
// reading is done.

import type { TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsModel, EventsSnap } from "../src/model.ts";

/** 活动's model on the device, once what it started reading has been read. */
export async function modelOn(device: TestDevice): Promise<EventsModel> {
  const model = device.model<EventsModel>("events");
  await device.settle();
  return model;
}

/**
 * Records came to the device, as the kernel tells an app when they arrive: the test device's watchers are woken by
 * its way to the city coming back (`online(true)`), and the app reads again.
 */
export async function arrive(device: TestDevice): Promise<void> {
  device.online(true);
  await device.settle();
}

/** What the model's source holds now. */
export const snapOf = (model: EventsModel): EventsSnap => model.sources.events.getSnapshot();

/** The event `id` as the model holds it now; throws when it holds none. */
export function one(model: EventsModel, id: string): Ev {
  const e = snapOf(model).world.get(id);
  if (!e) throw new Error(`no event ${id}`);
  return e;
}
