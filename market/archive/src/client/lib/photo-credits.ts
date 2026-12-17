const HEADER_BYTES = 256 * 1024;
const MAX_PACKETS = 8;
const EXIF = "Exif\u0000\u0000";
const PHOTOSHOP = "Photoshop 3.0\u0000";
const ARTIST = 0x013b;
const XP_KEYWORDS = 0x9c9e;
const IPTC_BY_LINE = 0x0250;
const IPTC_KEYWORDS = 0x0219;
const XMP = "http://ns.adobe.com/xap/1.0/\u0000";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DC = "http://purl.org/dc/elements/1.1/";
const utf8 = new TextDecoder("utf-8", { fatal: true });
const unicode = new TextDecoder("utf-16le", { fatal: true });
type Credits = { names: string[]; keywords: string[] };
const empty = (): Credits => ({ names: [], keywords: [] });

function add(out: Credits, key: keyof Credits, raw: string) {
  if (out[key].length >= 8) return;
  const value = raw.replace(/\0+$/u, "").trim().normalize("NFC");
  if (!value || value.length > (key === "names" ? 160 : 60) || /[<>\p{Cc}\p{Cf}]|(?:https?:|did:|www\.|@)/iu.test(value)) return;
  if (key === "names" && (!/\p{L}/u.test(value) || /^(?:unknown|n\/a|unnamed|anonymous|未署名|未知|佚名|匿名)$/iu.test(value))) return;
  if (!out[key].includes(value)) out[key].push(value);
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);
const starts = (data: Uint8Array, prefix: string) =>
  prefix.length <= data.length && data.subarray(0, prefix.length).every((v, i) => v === prefix.charCodeAt(i));

function exif(tiff: Uint8Array, out: Credits) {
  const data = view(tiff);
  const le = starts(tiff, "II");
  if ((!le && !starts(tiff, "MM")) || data.getUint16(2, le) !== 42) return;
  const ifd = data.getUint32(4, le);
  const n = data.getUint16(ifd, le);
  const end = ifd + 2 + 12 * n;
  if (ifd < 8 || n > 512 || end > tiff.length) return;
  for (let i = ifd + 2; i < end; i += 12) {
    const tag = data.getUint16(i, le);
    const type = data.getUint16(i + 2, le);
    if (!(tag === ARTIST && type === 2) && !(tag === XP_KEYWORDS && type === 1)) continue;
    const size = data.getUint32(i + 4, le);
    const p = size <= 4 ? i + 8 : data.getUint32(i + 8, le);
    if (size > 2048 || (size > 4 && p < end) || p + size > tiff.length) continue;
    const value = tiff.subarray(p, p + size);
    if (tag === ARTIST) add(out, "names", utf8.decode(value));
    else for (const word of unicode.decode(value).split(";")) add(out, "keywords", word);
  }
}

function photoshop(data: Uint8Array, out: Credits) {
  const reader = view(data);
  for (let i = 0; i + 12 <= data.length && reader.getUint32(i) === 0x3842494d; ) {
    const id = reader.getUint16(i + 4);
    const length = i + 6 + ((reader.getUint8(i + 6) + 2) & ~1);
    const size = reader.getUint32(length);
    const start = length + 4;
    const end = start + size;
    if (end > data.length) return;
    i = end + (size % 2);
    if (id !== 0x0404) continue;
    for (let p = start; p + 5 <= end && data[p] === 0x1c; ) {
      const field = reader.getUint16(p + 1);
      const span = reader.getUint16(p + 3);
      p += 5;
      if (span >= 0x8000 || p + span > end) return;
      if ((field === IPTC_BY_LINE || field === IPTC_KEYWORDS) && span <= 640)
        add(out, field === IPTC_BY_LINE ? "names" : "keywords", utf8.decode(data.subarray(p, p + span)));
      p += span;
    }
  }
}

function xmp(bytes: Uint8Array, out: Credits) {
  const xml = utf8.decode(bytes);
  if (typeof DOMParser === "undefined" || /<!DOCTYPE|<\?xml-stylesheet/iu.test(xml)) return;
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  const rdf = (node: Element, name: string) => node.namespaceURI === RDF && node.localName === name;
  if (!rdf(root, "RDF") && (root.localName !== "xmpmeta" || root.namespaceURI !== "adobe:ns:meta/")) return;
  const graph = rdf(root, "RDF") ? root : Array.from(root.children).find((n) => rdf(n, "RDF"));
  if (!graph) return;
  for (const description of graph.children) {
    if (!rdf(description, "Description") || description.getAttributeNS(RDF, "about") || description.getAttribute("rdf:about")) continue;
    for (const field of description.children) {
      if (field.namespaceURI !== DC || (field.localName !== "creator" && field.localName !== "subject")) continue;
      const names = field.localName === "creator";
      const list = field.firstElementChild;
      if (!list || !rdf(list, names ? "Seq" : "Bag")) continue;
      for (const item of list.children) {
        if (rdf(item, "li") && !item.childElementCount) add(out, names ? "names" : "keywords", item.textContent ?? "");
      }
    }
  }
}

export async function photoCredits(file: Blob): Promise<Credits> {
  try {
    const data = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer());
    const reader = view(data);
    if (reader.getUint16(0) !== 0xffd8) return empty();
    const out = empty();
    let conflict = false;
    for (let p = 2, packets = 0; p + 4 <= data.length && data[p] === 255; ) {
      while (data[p] === 255) p++;
      const marker = data[p++];
      if (marker === 0xda || marker === 0xd9) break;
      const length = reader.getUint16(p);
      if (length < 2 || p + length > data.length) break;
      const part = data.subarray(p + 2, p + length);
      p += length;
      if (marker !== 0xe1 && marker !== 0xed) continue;
      if (++packets > MAX_PACKETS) return empty();
      const found = empty();
      if (marker === 0xe1 && starts(part, EXIF)) exif(part.subarray(EXIF.length), found);
      else if (marker === 0xe1 && starts(part, XMP)) xmp(part.subarray(XMP.length), found);
      else if (marker === 0xed && starts(part, PHOTOSHOP)) photoshop(part.subarray(PHOTOSHOP.length), found);
      else continue;
      if (found.names.length) {
        if (!out.names.length) out.names = found.names;
        else if (out.names.length !== found.names.length || found.names.some((name) => !out.names.includes(name))) conflict = true;
      }
      for (const tag of found.keywords) add(out, "keywords", tag);
    }
    if (conflict) out.names = [];
    return out;
  } catch {
    return empty();
  }
}
