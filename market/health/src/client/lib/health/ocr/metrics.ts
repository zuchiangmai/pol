/* 化验单匹配要排的指标：目录加上化验单常见项目（身体成分是设备直接传的，不从化验单上读）。
   预先算好的向量（catalog-vectors.bin，scripts/gen-ocr-vectors.ts 生成）按这个顺序。单放一个文件：首页只要 LAB_CODES，不该把整个目录带进主线程的包。 */
import { CATALOG, type CatalogRow } from "../metrics/catalog.data.ts";
import { LAB_METRICS } from "../metrics/lab.ts";

export const OCR_METRICS: readonly CatalogRow[] = [...CATALOG, ...LAB_METRICS];
