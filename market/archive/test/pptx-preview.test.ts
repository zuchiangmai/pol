import { presentationMime } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

const ME = "did:zu:author";
const CITY = "did:zu:city";
const bytes = new Uint8Array([80, 75, 3, 4]);
const previewPages = [1, 2, 3].map((i) => ({ bytes: new Uint8Array([137, 80, 78, 71, i]), type: "image/png", w: 1280, h: 720 }));
const upload = { kind: "file", name: "slides.pptx", type: presentationMime("pptx"), bytes, pages: 79, previewPages } as const;

async function open(services: Record<string, FakeService> = {}) {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, services });
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const channel = await api.newChannel("Talks");
  const read = (id: string) => api.sources.archive.getSnapshot().blocks.get(id);
  return { device, api, channel, read };
}

test("public PPTX keeps the leading pages in author edits offline and preserves them across renames", async () => {
  const { device, api, channel, read } = await open();
  const result = await api.commands.addItem.run({ ...upload, channel });
  if (!result.ok) throw new Error(result.error.code);
  const { id } = result.data;
  const pages = read(id)?.previewPages;
  expect(pages).toHaveLength(3);
  expect(device.files.size).toBe(4);
  expect(device.records("arc/file")[0]?.body).not.toHaveProperty("previewPages");
  expect(device.records("arc/edit")[0]?.body).toMatchObject({
    pics: previewPages.map(() => ({ blob: { $type: "blob", mime: "image/png" }, w: 1280, h: 720 })),
  });
  for (const [index, page] of (pages ?? []).entries()) expect(await api.readFile(page.cid)).toEqual(previewPages[index]?.bytes);
  expect(await api.readFile(read(id)?.files?.[0]?.file ?? "")).toEqual(bytes);
  await api.edit("b", id, "title", "Revised");
  expect(read(id)).toMatchObject({ pending: true, title: "Revised", previewPages: pages });
  device.online(true);
  await device.settle();
  expect(read(id)?.pending).toBe(false);
  await api.mark(id, "mine");
  expect(read(id)?.previewPages).toBeUndefined();
  device.dispose();
});

test("private files, PDFs and older files without preview pages do not publish new pictures", async () => {
  const { device, api, channel, read } = await open();
  for (const item of [
    { ...upload, private: true },
    { ...upload, type: "application/pdf", name: "slides.pdf" },
    { ...upload, previewPages: [] },
  ]) {
    const result = await api.commands.addItem.run({ ...item, channel });
    if (!result.ok) throw new Error(result.error.code);
    expect(read(result.data.id)?.previewPages).toBeUndefined();
  }
  expect(device.records("arc/edit")).toHaveLength(0);
  expect(device.files.size).toBe(1);
  device.dispose();
});

test("a failed preview write never hides the original or shifts later pages up", async () => {
  const { device, api, channel, read } = await open();
  const original = device.ctx.files.put.bind(device.ctx.files);
  const put = vi.spyOn(device.ctx.files, "put");
  put.mockImplementationOnce(original);
  put.mockImplementationOnce(original);
  put.mockRejectedValueOnce(new Error("No space"));
  const result = await api.commands.addItem.run({ ...upload, channel });
  if (!result.ok) throw new Error(result.error.code);
  expect(read(result.data.id)?.previewPages).toHaveLength(1);
  expect(await api.readFile(read(result.data.id)?.files?.[0]?.file ?? "")).toEqual(bytes);
  device.dispose();
});

test("reading a local file does not fetch unrelated missing manuscripts", async () => {
  const { device, api } = await open();
  const { cid } = await device.ctx.files.put(bytes, upload.type);
  device.seed(ME, { type: "arc/article", key: "notes", to: CITY, body: { deck: "other", file: "absent", size: 32, lang: "en" } });
  await device.settle();
  const read = vi.spyOn(device.ctx.files, "read");
  expect(await api.readFile(cid)).toEqual(bytes);
  expect(read.mock.calls).toEqual([[cid]]);
  device.dispose();
});

test("cataloging and a manual note keep the same previews on the author's edit", async () => {
  const entries = ["en", "zh-Hans"].map((lang) => ({ lang, title: "Deck title", summary: "Introduction", keywords: ["slides"] }));
  const { device, api, channel, read } = await open({
    ai: async () => ({ text: JSON.stringify({ entries }), model: "m", tokens: 10, cut: false }),
  });
  device.online(true);
  await device.settle();
  const result = await api.commands.addItem.run({ ...upload, channel, tidy: { text: "Introduction", lang: "en" } });
  if (!result.ok) throw new Error(result.error.code);
  const { id } = result.data;
  await api.edit("b", id, "body", "Notes");
  await vi.waitFor(() => expect(read(id)?.catalog?.entries).toEqual(entries));
  expect(read(id)?.body).toBe("Notes");
  expect(read(id)?.previewPages).toHaveLength(3);
  device.dispose();
});
