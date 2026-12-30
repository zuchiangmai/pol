import { createServer } from "node:http";
import { Readable } from "node:stream";
import { CLIENT, fakeCanteen } from "./canteen-fake.ts";

const port = Number(process.env.PORT ?? 4113);
const base = `http://localhost:${port}/canteen`;
const canteen = fakeCanteen(base);

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const body = chunks.length ? { body: Buffer.concat(chunks) } : {};
  const out = await canteen.handle(new Request(`http://localhost:${port}${req.url}`, { method: req.method ?? "GET", headers, ...body }));
  res.writeHead(out.status, Object.fromEntries(out.headers));
  if (out.body) Readable.from(Buffer.from(await out.arrayBuffer())).pipe(res);
  else res.end();
}).listen(port, "127.0.0.1", () => {
  console.log(`Simulated canteen on ${base}, switches at ${base}/control`);
  console.log(`VITE_CANTEEN_URL=${base} VITE_CANTEEN_CLIENT=${CLIENT} npx vite apps/web --port 4112 --strictPort`);
});
