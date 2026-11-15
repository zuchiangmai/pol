// Development: a did:zu directory in memory on :4101, and a city's host on
// :4100 that keeps its data under .dev-data/. The page (Vite, :4102) passes
// its /.well-known/ to this host. Nothing here talks to https://plc.zuzalu.ink.
//
// Run: npm run dev   (and, in another terminal, npx vite packages/web --port 4102)

import { mkdirSync } from "node:fs";
import { MemoryDirectory } from "@pol/devdir";
import { createHandler, type Endpoint, endpoints, HandleTable, LiveBus, listen, problem, Relay, requireDid, Storage } from "@pol/host";
import { DidResolver, NonceStore } from "@pol/zu";

const root = new URL("../.dev-data/", import.meta.url).pathname;
mkdirSync(root, { recursive: true });

const directory = new MemoryDirectory();
await listen(directory.handler, 4101);

const storage = new Storage(root);
const handles = new HandleTable(root);
const keys = new DidResolver({ directory: "http://127.0.0.1:4101", refreshMs: 0, dev: true });
const nonces = new NonceStore();

/** Development only: a DID takes a .localhost handle on its own word. A city's rule decides this for real. */
const devHandle: Endpoint = {
  path: "dev-handle",
  methods: ["POST"],
  async handle(req) {
    const did = await requireDid(req, { isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub), nonces, dev: true });
    const handle = (await req.text()).trim().toLowerCase();
    if (!handle.endsWith(".localhost")) return problem(400, "development handles end with .localhost");
    handles.set(handle, did);
    return new Response(null, { status: 204 });
  },
};

const handler = createHandler(
  {
    storage,
    keys,
    handles,
    nonces,
    live: new LiveBus(),
    relay: new Relay(),
    loginPage: "http://localhost:4102/#/login",
    dev: true,
  },
  [...endpoints, devHandle],
);
await listen(handler, 4100);
console.log("directory http://127.0.0.1:4101 · host http://127.0.0.1:4100 · data", root);
