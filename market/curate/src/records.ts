// 策展's own record types, besides the shared ones in kinds/events.ts.
//
//   ev/places  by a curator or coordinator, to the city; key: "list";
//              body { places: string[] }: the city's usual places, the whole list
//   ev/trash   by a curator or coordinator, to the city; key: the event's ref;
//              body { on, series? }: on takes the event off every app, off puts
//              it back (V0.2's polis/trash; series is V0.2's, for events brought
//              in from elsewhere, which pol does not have)
//   ev/hosts   by the first host or a curator or coordinator, to the city;
//              key: the event's ref; body { hosts: string[] }: the whole host
//              list (V0.2's ev/hosts)
//
// The newest record by someone in office counts. ev/trash and ev/hosts say
// things every app that reads the calendar should honour; until kinds/events.ts
// carries them, only 策展 reads them.

import { type Infer, record, s } from "@pol/app-kit";

export const Places = record("ev/places", s.object({ places: s.array(s.text(120), 200) }));

const TrashSchema = s.object({ on: s.boolean(), series: s.optional(s.boolean()) });
export type TrashBody = Infer<typeof TrashSchema>;
export const Trash = record("ev/trash", TrashSchema);

const HostsSchema = s.object({ hosts: s.array(s.string(512), 50) });
export type HostsBody = Infer<typeof HostsSchema>;
export const Hosts = record("ev/hosts", HostsSchema);
