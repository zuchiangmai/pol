// 健康's wiring, made in the interface plugin's apply (index.ts) the first time the page is drawn:
// creates the browser HealthRuntime and wraps it in createController() so the page only receives
// reactive Sources and narrow HealthActions.

import type { HealthModel } from "../model.ts";
import { type Controller, type ControllerSinks, createController } from "./controller.ts";
import { createRuntime, type HealthShell } from "./runtime.ts";

export type { Controller as Wired, ControllerSinks as Sinks };

export async function wire(o: {
  readonly model: HealthModel;
  readonly shell: Pick<HealthShell, "go" | "toast"> & { me(): { id: string; name: string } };
  readonly sinks: ControllerSinks;
}): Promise<Controller> {
  const rt = createRuntime(o.shell, o.model, { scan: o.sinks.scan, apple: o.sinks.apple });
  return createController(rt, o.sinks);
}
