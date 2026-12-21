// @vitest-environment happy-dom
import { archiveMaterialsUnit, checkUnit, Materials } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appWords } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { blobRef } from "@pol/zu";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { ArchivePage } from "../src/client/page.tsx";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";
import { faceOf, kit, settle } from "./screens/draw.tsx";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const blob = blobRef(new Uint8Array([1, 2, 3]), "image/png");
const figure = { slide: 42, type: blob.mime, cid: blob.ref.toString(), w: 800, h: 600, size: blob.size, blob };
const publication = { lead: "An introduction", figures: [figure] };
const body = {
  kind: "text",
  title: "An illustrated talk",
  text: "## Opening\n\n**Read** this paragraph.\n\n![Chart](slide:42)\n\n## Details\n\n- Key point\n\n> Words\n> — Source",
  publication,
};

test("Archive only accepts bounded publications with matching image blobs", () => {
  expect(Materials.fits(body)).toBe(true);
  expect(Materials.fits({ ...body, publication: { figures: [{ ...figure, cid: "https://example.invalid/" }] } })).toBe(false);
  expect(Materials.fits({ ...body, publication: { figures: [{ ...figure, type: "image/svg+xml" }] } })).toBe(false);
  expect(Materials.fits({ ...body, publication: { figures: Array(81).fill(figure) } })).toBe(false);
  expect(Materials.fits({ ...body, publication: { figures: [], lead: "a".repeat(2001) } })).toBe(false);
});

test("the archived page renders the signed images and layout once, including after a text edit", async () => {
  const author = "did:zu:writer";
  const city = "did:zu:city";
  const device = start(archive, { city, me: author, residents: [author], roles: ["coordinator"], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  device.seed(author, { type: "arc/item", key: "story", to: city, body });
  const model = device.model<ArchiveModel>("archive");
  await device.settle();
  const id = idOf(`${author}~story`);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
  });
  const read = vi.fn((cid: string) => (cid === figure.cid ? "blob:chart" : ""));
  const props = {
    ...kit(),
    ...faceOf({}),
    useArchive: hookOf(model.sources.archive),
    useFile: read,
    sub: `b/${id}`,
    t: appWords("archive"),
  };
  await act(async () => root.render(createElement(ArchivePage, props)));
  await settle();
  const article = box.querySelector("article");
  expect(article?.querySelector("figure img")?.getAttribute("src")).toBe("blob:chart");
  expect(article?.querySelector("figcaption")?.textContent).toBe("Chart");
  expect(article?.querySelector("strong")?.textContent).toBe("Read");
  expect(article?.querySelector("ul li")?.textContent).toBe("Key point");
  expect(article?.querySelector("blockquote cite")?.textContent).toBe("Source");
  expect(box.textContent?.split(body.title)).toHaveLength(2);
  expect(article?.textContent?.split(publication.lead)).toHaveLength(2);
  expect(article?.textContent).not.toContain("slide:");
  const api = driveArchive(model);
  await expect(api.edit("b", id, "body", body.text.replace("slide:42", "slide:99"))).rejects.toThrow();
  await act(async () =>
    api.edit("b", id, "body", body.text.replace("Opening", "Revision @71:15 #42").replace("**Read**", "[71:15] **Read**")),
  );
  await settle();
  expect(box.querySelector("article h3")?.textContent).toBe("Revision");
  expect(box.querySelector("article strong")?.textContent).toBe("Read");
  expect(box.querySelector("article p strong")?.parentElement?.textContent).toBe("Read this paragraph.");
  expect(box.querySelector("article img")?.getAttribute("src")).toBe("blob:chart");
  expect(read.mock.calls.map(([cid]) => cid).filter(Boolean)).toContain(figure.cid);
  const item = checkUnit(archiveMaterialsUnit(city), device.records())
    .resolve(device.ctx.city.now())
    .archiveMaterials.find((m) => m.ref === `${author}~story`);
  expect(item?.publication).toEqual(publication);
  expect(item?.fullText).toBe(body.text.replace("Opening", "Revision"));
  expect(box.querySelector("article [data-t]")).toBeNull();
});
