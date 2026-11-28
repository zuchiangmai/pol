/* 开源许可（health/licenses，「更多」最底下「关于」一组进来）：健康应用直接用到的第三方组件、模型和数据，各自的许可证和版权行，
   LOINC 要求的署名原文，和 MIT、ISC、Apache-2.0 的全文（点开才展开）。不用开库。
   清单照 package.json 和各包自带的 LICENSE 核对过（2026-11-18）；包里没带 LICENSE 的（SQLite3 Multiple Ciphers、node-qrcode、jsQR）照上游仓库的 LICENSE；jsQR 的没填版权行，只写作者；加了新的第三方依赖要在这里补一行。
   许可证原文、版权行、LOINC 署名都是英文原样，不翻译。 */

import { domain } from "@pol/locale/words";
import apacheText from "../../../../node_modules/pdfjs-dist/LICENSE?raw";
import { TopBar } from "./parts.tsx";

const t = domain("health");

type License = "MIT" | "ISC" | "Apache-2.0";
interface Item {
  name: string;
  license: License | "Public domain" | "LOINC License" | "UCUM License";
  /** 版权行（各包 LICENSE 里的原文）；没有统一版权行的（模型）写出处 */
  by: string;
  url?: string;
}

export const ITEMS: Item[] = [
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
  { name: "cmdk", license: "MIT", by: "Copyright (c) 2022 Paco Coursey", url: "https://github.com/pacocoursey/cmdk" },
  {
    name: "SQLite3 Multiple Ciphers",
    license: "MIT",
    by: "Copyright (c) 2019-2026 Ulrich Telle",
    url: "https://github.com/utelle/SQLite3MultipleCiphers",
  },
  { name: "SQLite", license: "Public domain", by: "SQLite Consortium", url: "https://sqlite.org/copyright.html" },
  { name: "noble-curves, noble-hashes", license: "MIT", by: "Copyright (c) 2022 Paul Miller", url: "https://paulmillr.com/noble/" },
  { name: "fflate", license: "MIT", by: "Copyright (c) 2026 Arjun Barrett", url: "https://github.com/101arrowz/fflate" },
  { name: "PDF.js", license: "Apache-2.0", by: "Copyright 2024 Mozilla Foundation", url: "https://mozilla.github.io/pdf.js/" },
  { name: "ONNX Runtime Web", license: "MIT", by: "Copyright (c) Microsoft Corporation", url: "https://onnxruntime.ai" },
  { name: "Tokenizers.js", license: "Apache-2.0", by: "Hugging Face", url: "https://www.npmjs.com/package/@huggingface/tokenizers" },
  { name: "node-qrcode", license: "MIT", by: "Copyright (c) 2012 Ryan Day", url: "https://github.com/soldair/node-qrcode" },
  { name: "jsQR", license: "Apache-2.0", by: "Cosmo Wolfe", url: "https://github.com/cozmo/jsQR" },
  { name: "PP-OCRv5", license: "Apache-2.0", by: "PaddlePaddle Authors", url: "https://github.com/PaddlePaddle/PaddleOCR" },
  { name: "multilingual-e5-small", license: "MIT", by: "intfloat", url: "https://huggingface.co/intfloat/multilingual-e5-small" },
  /* 指标目录（catalog.data.ts）里的 LOINC 代码和名称：不论经谁转手，都要按 LOINC 许可署名 */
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

/** LOINC 许可要求的署名，原文照录 */
const LOINC_NOTICE =
  "This product includes all or a portion of the LOINC® table, LOINC panels and forms file, LOINC document ontology file, and/or LOINC hierarchies file, or is derived from one or more of the foregoing, subject to a license from Regenstrief Institute, Inc. LOINC is a registered United States trademark of Regenstrief Institute, Inc. Full license: https://loinc.org/license/";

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

/** 原文按 80 列硬断行，手机上会长短交错：段内的换行并成空格，只留段与段之间的空行 */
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
      <TopBar title={t("开源许可")} back="page" onBack={back} />
      <p className="h-help">{t("PhysiMind 使用了以下开源组件和数据，感谢它们的作者")}</p>

      <ul className="h-rows h-lic-list" aria-label={t("组件")}>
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

      <h3 className="h-sect">LOINC</h3>
      <p className="h-lic-notice">{LOINC_NOTICE}</p>

      <h3 className="h-sect">{t("许可证全文")}</h3>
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
