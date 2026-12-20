import { TAPE_FILE_TYPE, transcriptBytes, utf8 } from "@pol/app-kit/kinds";
import { type BlobRef, Cid, RAW, type ValueMap } from "@pol/zu";

function publicPdf(lines: string[]) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...lines.map(
      (_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Contents ${i + 5} 0 R /Resources << /Font << /F1 7 0 R >> >> >>`,
    ),
    ...lines.map((line) => {
      const text = `BT /F1 18 Tf 48 185 Td (${line}) Tj ET\n`;
      return `<< /Length ${text.length} >>\nstream\n${text}endstream`;
    }),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let file = "%PDF-1.7\n";
  const offsets = objects.map((o, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return offset.toString().padStart(10, "0");
  });
  const off = file.length;
  file += `xref\n0 8\n0000000000 65535 f \n${offsets.map((n) => `${n} 00000 n \n`).join("")}`;
  return utf8(`${file}trailer\n<< /Root 1 0 R /Size 8 >>\nstartxref\n${off}\n%%EOF\n`);
}

function publicAudio() {
  const rate = 8000;
  const frames = rate * 20;
  const bytes = new Uint8Array(44 + frames);
  const header = new DataView(bytes.buffer);
  bytes.set(utf8("RIFF"), 0);
  header.setUint32(4, 36 + frames, true);
  bytes.set(utf8("WAVEfmt "), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate, true);
  header.setUint16(32, 1, true);
  header.setUint16(34, 8, true);
  bytes.set(utf8("data"), 36);
  header.setUint32(40, frames, true);
  for (let i = 0; i < frames; i++) {
    const hz = i < frames / 2 ? 330 : 440;
    bytes[44 + i] = Math.round(128 + 8 * Math.sin((2 * Math.PI * hz * i) / rate));
  }
  return bytes;
}

export function publicReplayFixture(eventRef: string, start = Date.now() - 120_000) {
  const lines = ["The river sensors record hourly readings.", "The blue curve shows a 23 percent change."];
  const transcript = transcriptBytes({ segs: lines.map((text, i) => ({ t: i * 10_000, d: 10_000, sp: "1", text })) });
  const pdf = publicPdf(lines);
  const make = (bytes: Uint8Array, mime: string) => {
    const cid = Cid.of(RAW, bytes);
    const blob: BlobRef = { $type: "blob", ref: cid, mime, size: bytes.length };
    return { cid, bytes, blob };
  };
  const tr = make(transcript, TAPE_FILE_TYPE),
    file = make(pdf, "application/pdf"),
    audio = make(publicAudio(), "audio/wav");
  const event: ValueMap = {
    title: "River readings",
    about: "A session on river sensors.",
    place: "Workshop",
    start,
    end: start + 20_000,
    scope: "public",
  };
  const take: ValueMap = {
    title: "Recording · River readings",
    event: eventRef,
    start,
    end: start + 20_000,
    speakers: [{ sp: "1", name: "Presenter" }],
    mime: "audio/wav",
    parts: [{ n: 0, t0: 0, dur: 20000, lv: "", mime: "audio/wav", file: audio.cid.toString(), size: audio.bytes.length, blob: audio.blob }],
    text: { file: tr.cid.toString(), size: tr.bytes.length, blob: tr.blob },
  };
  const slide: ValueMap = {
    kind: "file",
    title: "River readings slides",
    event: eventRef,
    creator: [{ name: "Presenter", roleName: "Presenter" }],
    pages: 2,
    w: 720,
    h: 405,
    file: { cid: file.cid.toString(), type: "application/pdf", name: "readings.pdf", size: file.bytes.length, blob: file.blob },
  };
  return { event, take, slide, blobs: [tr, file, audio] };
}
