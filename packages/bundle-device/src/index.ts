// pol-device: the device kernel (ARCHITECTURE.md "内核"), the health group
// (zumind 0132) and the boot-group apps. The page adds a layer with its own
// origin for the host row.
//
// Sensitive record types, signed only with the person's yes each time in the
// kernel's dialog: passes (cap/grant) alone. Signing asks as little as it can
// (zumind 0142): a city's governance records (city/role) and publishing or
// withdrawing an app (app/listing, app/withdrawal) are signed without a
// dialog. The person agreed when they installed the app that signs them, and
// again with the button they pressed. The list is this row's config, so a
// layer can put a type back; 出品 keeps what the dialog says of its two types.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-device",
  patches: [
    {
      op: "insert",
      row: { id: "keys", name: "@pol/device/keys", config: { sensitive: ["cap/grant"] } },
    },
    { op: "insert", row: { id: "confirm", name: "@pol/device/confirm" } },
    { op: "insert", row: { id: "services", name: "@pol/device/services" } },
    { op: "insert", row: { id: "env", name: "@pol/device/env" } },
    {
      op: "insert",
      row: {
        id: "views",
        name: "@pol/device/views",
        config: { open: ["workshop.page", "push.page", "passport.page", "home.apps", "app.page", "person.page"] },
      },
    },
    { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal" } } },
    {
      op: "insert",
      row: {
        id: "health",
        name: "group",
        group: true,
        isolate: { data: "health" },
        config: [{ id: "data-health", name: "@pol/device/data", config: { space: "health" } }],
      },
    },
    // The one way out to the city's host; the page gives it its own origin.
    { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: "http://127.0.0.1:4100" } } },
    { op: "insert", row: { id: "host", name: "@pol/device/host-link", config: { origin: "http://127.0.0.1:4100" } } },
    // Local first: the store answers from this device; sync keeps it in line with the host.
    { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: "https://plc.zuzalu.ink", dev: false } } },
    { op: "insert", row: { id: "sync", name: "@pol/device/sync" } },
    // The directory lost the person's identity: it is registered again, and nothing is sent until it is (registration.ts).
    { op: "insert", row: { id: "registration", name: "@pol/device/registration" } },
    // Files for apps: kept here first, given to the host after the records that refer to them.
    { op: "insert", row: { id: "files", name: "@pol/device/files" } },
    // 同网: devices nearby see each other and hand each other bytes, end-to-end encrypted (packages/device near.ts).
    // It signs only its own card, never written; an app opens it with a `near.topics` grant on its own row.
    { op: "insert", row: { id: "near", name: "@pol/device/near", intercept: { keys: { types: ["near/card"] } } } },
    { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
    { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: "", label: "本城" } } },
    // What each person is called: their card, the city's reading of their V0.2 card, their space's name.
    { op: "insert", row: { id: "names", name: "@pol/device/names" } },
    { op: "insert", row: { id: "clock", name: "@pol/device/clock" } },
    { op: "insert", row: { id: "random", name: "@pol/device/random" } },
    // Each resident's space on the city's host, and the page at /@name (packages/garden).
    {
      op: "insert",
      row: { id: "garden", name: "@pol/garden/device", config: { origin: "http://127.0.0.1:4100", city: "", label: "本城" } },
    },
    { op: "insert", row: { id: "apps", name: "@pol/device/apps", config: { key: "pol.apps" } } },
    // What the person chose among apps follows them to their other devices, in one sealed record of their own
    // (packages/device roster.ts, zumind 0163); the page says which city's roster this is.
    {
      op: "insert",
      row: { id: "roster", name: "@pol/device/roster", config: { part: "" }, intercept: { keys: { types: ["me/box"] } } },
    },
    // The cities this page keeps and where each one is (zumind 0157). The page names its own city and the one it
    // shows; with neither, as in a test, it keeps nothing and carries nothing.
    { op: "insert", row: { id: "places", name: "@pol/device/places", config: { directory: "https://plc.zuzalu.ink", dev: false } } },
    { op: "insert", row: { id: "app-services", name: "@pol/app-services" } },
    // 日志 and 设置's 语言 and 数据, V0.2's pages drawn by the React layer; the shell shows them under /settings/.
    { op: "insert", row: { id: "app-log", name: "@pol/app-log" } },
    { op: "insert", row: { id: "app-hall", name: "@pol/app-hall" } },
    {
      op: "insert",
      row: {
        id: "app-workshop",
        name: "@pol/app-workshop",
        config: { city: "", label: "本城" },
        intercept: { keys: { types: ["app/takedown", "app/default"] } },
      },
    },
    {
      op: "insert",
      row: {
        id: "app-push",
        name: "@pol/app-push",
        config: { city: "", label: "本城" },
        intercept: { keys: { types: ["app/listing", "app/withdrawal"] } },
      },
    },
    {
      op: "insert",
      row: {
        id: "app-passport",
        name: "@pol/app-passport",
        config: { city: "", label: "本城" },
        intercept: { keys: { types: ["city/role", "pol/passport"] } },
      },
    },
    // The upgrade from V0.2 on this device (packages/upgrade README.md "设备一面"): it signs, as the person, the
    // two-way link, their application to enter the city and what they wrote in V0.2, and keeps its table of steps
    // on the device. The V0.2 city is read from the city's v02/roster. Its grant is the upgrade's WRITES and its
    // TABLE_TYPE (packages/upgrade/test/continuity.test.ts keeps the lists the same).
    {
      op: "insert",
      row: {
        id: "upgrade",
        name: "@pol/upgrade/device",
        config: {},
        intercept: {
          keys: {
            types: [
              "v02/from",
              "city/role",
              "notice/post",
              "ev/event",
              "ev/join",
              "ev/seen",
              "ev/review",
              "ev/hosts",
              "ev/ok",
              "ev/places",
              "arc/item",
              "arc/comment",
              "site/card",
              "site/page",
              "site/index",
              "garden/name",
              "pod/show",
              "pod/episode",
              "tape/take",
              "tape/part",
              "tape/text",
              "tape/mark",
              "arc/file",
              "sola/auto",
              "sola/follow",
              "sola/rule",
              "sola/bind",
              "sola/pick",
              "sola/skip",
              "sola/account",
              "ev/trash",
              "arc/hide",
              "tape/who",
              "tape/tr",
              "tape/flip",
              "arc/deck",
              "arc/qa",
              "live/say",
              "live/lean",
              "live/hide",
              "live/mark",
              "live/poll",
              "live/vote",
              "live/round",
              "live/stage",
              "arc/channel",
              "ev/step",
              "ev/here",
              "polis/invite",
              "polis/open",
              "polis/home",
              "door/site",
              "app/release",
              "me/box",
            ],
          },
          data: { read: ["upgrade/steps"], write: ["upgrade/steps"] },
        },
      },
    },
  ],
} as const satisfies Layer;
