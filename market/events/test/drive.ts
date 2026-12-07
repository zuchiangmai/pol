import type { TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsModel, EventsSnap } from "../src/model.ts";
import { driveEvents, type EventsDriver } from "./cmd-driver.ts";

export async function modelOn(device: TestDevice): Promise<EventsDriver> {
  const model = device.model<EventsModel>("events");
  await device.settle();
  return driveEvents(model);
}

export async function arrive(device: TestDevice): Promise<void> {
  device.online(true);
  await device.settle();
}

export const snapOf = (model: Pick<EventsModel, "sources">): EventsSnap => model.sources.events.getSnapshot();

export function one(model: Pick<EventsModel, "sources">, id: string): Ev {
  const e = snapOf(model).world.get(id);
  if (!e) throw new Error(`no event ${id}`);
  return e;
}
