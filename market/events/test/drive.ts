import type { TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsModel, EventsSnap } from "../src/model.ts";

export async function modelOn(device: TestDevice): Promise<EventsModel> {
  const model = device.model<EventsModel>("events");
  await device.settle();
  return model;
}

export async function arrive(device: TestDevice): Promise<void> {
  device.online(true);
  await device.settle();
}

export const snapOf = (model: EventsModel): EventsSnap => model.sources.events.getSnapshot();

export function one(model: EventsModel, id: string): Ev {
  const e = snapOf(model).world.get(id);
  if (!e) throw new Error(`no event ${id}`);
  return e;
}
