// pol-host: the host kernel (ARCHITECTURE.md "Kernel and default plugins"). Every service is a row,
// and each mounts its own endpoints on the http row.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-host",
  patches: [
    { op: "insert", row: { id: "http", name: "@pol/host/http", config: { port: 4100, hostname: "127.0.0.1", origins: [] } } },
    {
      op: "insert",
      row: { id: "did", name: "@pol/host/did", config: { data: ".pol-data", directory: "https://plc.zuzalu.ink", dev: false } },
    },
    { op: "insert", row: { id: "auth", name: "@pol/host/auth", config: {} } },
    { op: "insert", row: { id: "records", name: "@pol/host/records", config: { data: ".pol-data" } } },
    { op: "insert", row: { id: "sync", name: "@pol/host/sync" } },
    { op: "insert", row: { id: "blobs", name: "@pol/host/blobs" } },
    { op: "insert", row: { id: "cities", name: "@pol/host/cities" } },
    { op: "insert", row: { id: "svc", name: "@pol/host/registry" } },
    // The city's services (ARCHITECTURE.md "Kernel and default plugins"): off until the city's patch turns one on.
    // Provider keys come from the host's environment, named by each row's keyEnv.
    { op: "insert", row: { id: "ai", name: "@pol/svc-ai", config: {}, disabled: true } },
    { op: "insert", row: { id: "stt", name: "@pol/svc-stt", config: {}, disabled: true } },
    { op: "insert", row: { id: "link", name: "@pol/svc-link", config: {}, disabled: true } },
    { op: "insert", row: { id: "geo", name: "@pol/svc-geo", config: {}, disabled: true } },
    { op: "insert", row: { id: "sola", name: "@pol/svc-sola", config: {}, disabled: true } },
    { op: "insert", row: { id: "social", name: "@pol/svc-social", config: {}, disabled: true } },
    { op: "insert", row: { id: "echo", name: "@pol/svc-echo", config: {}, disabled: true } },
    { op: "insert", row: { id: "zutalk", name: "@pol/svc-zutalk", config: {}, disabled: true } },
    // Link screenshots: needs a headless browser on the machine, named by the row's browser.
    { op: "insert", row: { id: "shot", name: "@pol/svc-shot", config: {}, disabled: true } },
    // Pictures drawn from a sentence (OpenRouter): 活动's 纪念章.
    { op: "insert", row: { id: "art", name: "@pol/svc-art", config: {}, disabled: true } },
    // Which of the rows above coordinators turn on and off in 大使馆 (zumind 0182): none until a layer's `offer` names
    // them, each with its default; a row it does not name keeps what the layer says.
    { op: "insert", row: { id: "switch", name: "@pol/svc-switch", config: { offer: {} } } },
    // Same-network transfer (在地传输): who sees whom, and the pass for the iroh relay. Off until a layer turns it on.
    { op: "insert", row: { id: "near", name: "@pol/near/host", config: {}, disabled: true } },
    // Each resident's space: names (/@name), what each person keeps, a quota (packages/garden).
    { op: "insert", row: { id: "garden", name: "@pol/garden/host", config: {} } },
    // What search engines and link previews get of the site (packages/city-head, zumind 0173): the page with its head
    // filled from the city's card, robots.txt, sitemap.xml. Mounts nothing until a layer names the built page (`page`).
    { op: "insert", row: { id: "head", name: "@pol/city-head", config: {} } },
    // The upgrade from V0.2 (packages/upgrade): off until the operator's patch turns it on and says where V0.2's data is.
    { op: "insert", row: { id: "upgrade", name: "@pol/upgrade/host", disabled: true, config: {} } },
  ],
} as const satisfies Layer;
