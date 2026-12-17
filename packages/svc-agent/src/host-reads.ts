import { calendarFromHeld, publicEventCommands, publicEventIndex, publicEventReads } from "@pol/app-kit/kinds";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import type { Storage } from "@pol/host";
import { SEAT_STEP_TYPES } from "@pol/zu";
import type { AgentToolsService } from "./agent.ts";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";

export const { commands: hostCommands, ownsRecord: requiresPublicProjection, needsDeviceAccess } = publicEventReads;

const eventTypes = ["ev/event", "ev/edit", "ev/hosts", "ev/review", "ev/trash", "ev/places", "sola/account", "sola/auto", "v02/link"];
const watched = [...eventTypes, CITY_CARD_TYPE, ...SEAT_STEP_TYPES, "city/role", "city/invite"];
export function createPublicCalendarReader(storage: Storage, city: string) {
  const version = () => watched.map((type) => storage.catalog.version(city, type)).join(",");
  let cached: { version: string; events: ReturnType<typeof publicEventIndex> } | undefined;
  return async () => {
    const at = storage.now();
    const before = version();
    const current = () => version() === before;
    if (cached?.version === before) return { at, events: cached.events, current };
    const { reader, queryMany } = createStorageCityReader(storage, "", at);
    let incomplete = false;
    const checkedQuery: typeof reader.query = async (query) => {
      const rows = await reader.query(query);
      if (rows.some((row) => row.header.body !== null && row.body === undefined)) incomplete = true;
      return rows;
    };
    const { view } = await loadFoldedCityView(storage, { query: checkedQuery, localQuery: checkedQuery }, city, "", city);
    if (incomplete || view.closed || !view.loaded) return;
    const held = await queryMany(eventTypes.map((type) => ({ to: city, type, ...(type === "v02/link" ? { by: city } : {}) })));
    if (held.some((r) => r.body === undefined) || !current()) return;
    const events = publicEventIndex(calendarFromHeld(held, view));
    cached = { version: before, events };
    return { at, events, current };
  };
}

export function registerPublicReads(service: AgentToolsService, storage: Storage, city: string) {
  const commands = publicEventCommands(createPublicCalendarReader(storage, city));
  for (const [name, command] of Object.entries(commands)) {
    service.register({ plugin: "events", name: `events_${name}`, who: "resident", capability: "records", command, publicRead: true });
  }
}
