import { expect, test } from "vitest";
import { pdfPurpose } from "../src/deck-audio.ts";
import { utf8Bytes } from "./fixtures/event-media.ts";

test("classifies PDF structure without rendering, persisting visuals or trusting file names", () => {
  const doc = (box: string, extra = "") => pdfPurpose(utf8Bytes(`%PDF-1.7\n<< /Type /Pages /Count 6 /MediaBox ${box} ${extra} >>`));
  expect(doc("[0 0 960 540]")).toBe("slides");
  expect(doc("[0\n0\n540\n960]", "/Rotate 90")).toBe("slides");
  expect(doc("[0 0 540 960]")).toBe("document");
  expect(doc("[0 0 1440 810]", "/Title (Event Recap)")).toBe("document");
  expect(doc("[0 0 1440 810]", "/Title <FEFF56FE65877A3F>")).toBe("document");
  expect(doc("[0 0 612 792]", "/Title (Toolkit) /Creator (Keynote)")).toBe("document");
  expect(doc("[0 0 612 792]", "/Creator (Keynote)")).toBe("document");
  expect(doc("[0 0 1280 720]", "/Title (Practical Slides) /Creator (Google Slides)")).toBe("slides");
  expect(doc("[0 0 1280 720]", "/Title (Workshop) /Title (Checklist)")).toBe("slides");
  expect(pdfPurpose(utf8Bytes("%PDF-1.7\n/Title (Reading Checklist) /Creator (Canva) /Count 2 /MediaBox [0 0 842 597]"))).toBe("document");
  expect(doc("[0 0 960 960]")).toBe("unknown");
  expect(doc("[0 0 960 960]", "/Creator (Keynote)")).toBe("slides");
  expect(pdfPurpose(utf8Bytes("<html>slides</html>"))).toBe("unknown");
});
