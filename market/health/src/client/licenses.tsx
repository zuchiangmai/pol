import { domain } from "@pol/locale/words";
import apacheText from "../../../../node_modules/pdfjs-dist/LICENSE?raw";
import { TopBar } from "./parts.tsx";

const t = domain("health");

type License = "MIT" | "ISC" | "Apache-2.0";
interface Item {
  name: string;
  license: License | "Public domain" | "CC0 1.0" | "Lottie Simple License" | "LOINC License" | "UCUM License";
  by: string;
  url?: string;
}

const ITEMS: Item[] = [
  { name: "React", license: "MIT", by: "Copyright (c) Meta Platforms, Inc. and affiliates.", url: "https://react.dev" },
  { name: "Radix UI", license: "MIT", by: "Copyright (c) 2022 WorkOS", url: "https://www.radix-ui.com" },
  {
    name: "Lucide",
    license: "ISC",
    by: "Copyright (c) 2026 Lucide Icons and Contributors; icons derived from Feather: Copyright (c) 2013-present Cole Bemis (MIT)",
    url: "https://lucide.dev",
  },
  {
    name: "React DayPicker",
    license: "MIT",
    by: "Copyright (c) 2014-2025 Giampaolo Bellavite and contributors",
    url: "https://daypicker.dev",
  },
  {
    name: "PyCVDRisk (China-PAR coefficients)",
    license: "MIT",
    by: "Copyright (c) 2024 CVD Risk Calculator Contributors",
    url: "https://github.com/m-aljasem/PyCVDRisk",
  },
  { name: "cmdk", license: "MIT", by: "Copyright (c) 2022 Paco Coursey", url: "https://github.com/pacocoursey/cmdk" },
  {
    name: "SQLite3 Multiple Ciphers",
    license: "MIT",
    by: "Copyright (c) 2019-2026 Ulrich Telle",
    url: "https://github.com/utelle/SQLite3MultipleCiphers",
  },
  { name: "SQLite", license: "Public domain", by: "SQLite Consortium", url: "https://sqlite.org/copyright.html" },
  { name: "noble-curves, noble-hashes", license: "MIT", by: "Copyright (c) 2022 Paul Miller", url: "https://paulmillr.com/noble/" },
  { name: "aci-verifier", license: "Apache-2.0", by: "Dstack-TEE", url: "https://github.com/Dstack-TEE/private-ai-gateway" },
  { name: "dcap-qvl", license: "Apache-2.0", by: "Phala Network", url: "https://github.com/Phala-Network/dcap-qvl" },
  {
    name: "@peculiar/asn1-schema, asn1-x509",
    license: "MIT",
    by: "Copyright (c) 2020 Peculiar Ventures",
    url: "https://github.com/PeculiarVentures/asn1-schema",
  },
  {
    name: "buffer",
    license: "MIT",
    by: "Copyright (c) Feross Aboukhadijeh, and other contributors",
    url: "https://github.com/feross/buffer",
  },
  { name: "fflate", license: "MIT", by: "Copyright (c) 2026 Arjun Barrett", url: "https://github.com/101arrowz/fflate" },
  { name: "PDF.js", license: "Apache-2.0", by: "Copyright 2024 Mozilla Foundation", url: "https://mozilla.github.io/pdf.js/" },
  { name: "node-qrcode", license: "MIT", by: "Copyright (c) 2012 Ryan Day", url: "https://github.com/soldair/node-qrcode" },
  {
    name: "zxing-wasm (ZXing-C++)",
    license: "MIT",
    by: "Copyright (c) Ze-Zheng Wu & ZXing-C++ Contributors",
    url: "https://github.com/Sec-ant/zxing-wasm",
  },
  { name: "Bell, meditation", license: "CC0 1.0", by: "fauxpress, Freesound", url: "https://freesound.org/people/fauxpress/sounds/42095/" },
  {
    name: "Singing bowl strike sound",
    license: "CC0 1.0",
    by: "inoshirodesign, Freesound",
    url: "https://freesound.org/people/inoshirodesign/sounds/271370/",
  },
  {
    name: "Flowers animation",
    license: "Lottie Simple License",
    by: "Tarryn Myburgh, LottieFiles",
    url: "https://lottiefiles.com/free-animation/flowers-1MQHkIWS3W",
  },
  {
    name: "LOINC",
    license: "LOINC License",
    by: "Copyright (c) 1995 Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee",
    url: "https://loinc.org/license/",
  },
  {
    name: "UCUM",
    license: "UCUM License",
    by: "Copyright 1999-2024 Regenstrief Institute, Inc.",
    url: "https://unitsofmeasure.org/license",
  },
];

const LOINC_NOTICE =
  "This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc. Names and synonyms used to recognize lab reports come from LOINC 2.83 and its Chinese (zh-CN) linguistic variant.";

const FLOWERS_NOTICE =
  "The flowers shown after check-in are “Flowers” by Tarryn Myburgh, from LottieFiles. They were shortened to a single opening, and a still picture was made from it. The original and both changed files are under the Lottie Simple License (FL 9.13.21), are provided as is without warranty, and may be reused under that same license:";
const FLOWERS_LICENSE = "https://lottiefiles.com/page/license";

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC_TEXT = `Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

const reflow = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");

const TEXTS: [License, string][] = [
  ["MIT", MIT_TEXT],
  ["ISC", ISC_TEXT],
  ["Apache-2.0", apacheText],
];

export function Licenses({ back }: { back: () => void }) {
  return (
    <div className="h-page h-lic">
      <TopBar title={t("Open Source Licenses")} back="page" onBack={back} />
      <p className="h-help">{t("PhysiMind uses the following open source components and data. Thanks to their authors.")}</p>

      <ul className="h-rows h-lic-list" aria-label={t("Components")}>
        {ITEMS.map((it) => (
          <li key={it.name}>
            <div className="h-lic-row">
              {it.url ? (
                <a className="h-lic-n" href={it.url} target="_blank" rel="noopener noreferrer">
                  {it.name}
                </a>
              ) : (
                <span className="h-lic-n">{it.name}</span>
              )}
              <span className="h-lic-l">{it.license}</span>
              <p className="h-lic-by">{it.by}</p>
            </div>
          </li>
        ))}
      </ul>

      <h2 className="h-sect">LOINC</h2>
      <p className="h-lic-notice">{LOINC_NOTICE}</p>

      <h2 className="h-sect">Lottie Simple License</h2>
      <p className="h-lic-notice">
        {FLOWERS_NOTICE}{" "}
        <a href={FLOWERS_LICENSE} target="_blank" rel="noopener noreferrer">
          {FLOWERS_LICENSE}
        </a>
      </p>

      <h2 className="h-sect">{t("Full License Texts")}</h2>
      <div className="h-lic-texts">
        {TEXTS.map(([name, text]) => (
          <details key={name}>
            <summary>{name}</summary>
            <pre>{reflow(text)}</pre>
          </details>
        ))}
      </div>
    </div>
  );
}
