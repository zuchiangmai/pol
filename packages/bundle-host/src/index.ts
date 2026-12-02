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
    { op: "insert", row: { id: "ai", name: "@pol/svc-ai", config: {}, disabled: true } },
    { op: "insert", row: { id: "stt", name: "@pol/svc-stt", config: {}, disabled: true } },
    { op: "insert", row: { id: "link", name: "@pol/svc-link", config: {}, disabled: true } },
    { op: "insert", row: { id: "live", name: "@pol/svc-live", config: {}, disabled: true } },
    { op: "insert", row: { id: "geo", name: "@pol/svc-geo", config: {}, disabled: true } },
    { op: "insert", row: { id: "sola", name: "@pol/svc-sola", config: {}, disabled: true } },
    { op: "insert", row: { id: "social", name: "@pol/svc-social", config: {}, disabled: true } },
    { op: "insert", row: { id: "echo", name: "@pol/svc-echo", config: {}, disabled: true } },
    { op: "insert", row: { id: "zutalk", name: "@pol/svc-zutalk", config: {}, disabled: true } },
    { op: "insert", row: { id: "shot", name: "@pol/svc-shot", config: {}, disabled: true } },
    { op: "insert", row: { id: "art", name: "@pol/svc-art", config: {}, disabled: true } },
    { op: "insert", row: { id: "switch", name: "@pol/svc-switch", config: { offer: {} } } },
    { op: "insert", row: { id: "near", name: "@pol/near/host", config: {}, disabled: true } },
    { op: "insert", row: { id: "garden", name: "@pol/garden/host", config: {} } },
    { op: "insert", row: { id: "head", name: "@pol/city-head", config: {} } },
    { op: "insert", row: { id: "upgrade", name: "@pol/upgrade/host", disabled: true, config: {} } },
  ],
} as const satisfies Layer;
