import type { InternalRoute } from "./routes.ts";

/** One kind of work waiting for the person on the events home, as an app hands it to the `events.duties` place. */
export interface DutyItem {
  readonly kind: "signup" | "event-review" | "space-review";
  readonly count: number;
  readonly target: InternalRoute;
}
