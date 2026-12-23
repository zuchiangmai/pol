import type { Pack } from "../load.ts";

const DOMAIN = /^\.\.\/hans\/(.+)\.json$/;
const files = import.meta.glob<Readonly<Record<string, string>>>("../hans/*.json", { eager: true, import: "default" });

const pack: Pack = Object.fromEntries(
  Object.entries(files).flatMap(([path, entries]) => {
    const domain = DOMAIN.exec(path)?.[1];
    return domain ? [[domain, entries] as const] : [];
  }),
);

export default pack;
