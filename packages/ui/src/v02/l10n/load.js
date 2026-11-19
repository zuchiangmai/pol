/* 内置的语言包：packs/<语言>.json 是 { 域: { 编号: 译文 } }，跟着城邦的代码走，算「作者自带」。
   开机时按回退链只载用得到的那几门：挑译文走到原文（简体）就停（lib/i18n.js 的 resolve），排在原文后面的一门也用不上，
   所以简体的人一门都不载，繁体的人不载英文。meta.json 是原文改过的旧编号（prev）和关键文案（key），由 npm run l10n 生成。
   社区的语言包（别人发的、机翻的）由语言服务经 setCommunity 交进来，和内置的合在一起逐句挑（lib/i18n.js 的 resolve）。
   catalog.json 是全部原文和给译者看的说明，开机不载；覆盖度、导出待译、机翻时才按需取。
   挑好的译文 i18n.js 存在这台设备上，记着这一版语言包的指纹（__L10N_REV__，vite.config.ts 算的）：
   对得上（l10nReady），开机就先用存着的，语言包在后台载，到了再换一遍。 */
import { chain, resolve, use, packsFor, cachedRev, SOURCE } from "../lib/i18n.js";
import META from "./meta.json";
import { VERSION } from "../../version.ts";

const PACKS = import.meta.glob("./packs/*.json", { import: "default" });
/* pol：语言包跟着 @pol/ui 的版本走（V0.2 是构建时算的指纹 __L10N_REV__） */
const REV = VERSION;
let builtin = [], community = [], loaded = false;

/* 仓库里带了哪几门语言 */
export const builtinLocales = () => Object.keys(PACKS).map((p) => p.slice("./packs/".length, -".json".length));
export const catalog = () => import("./catalog.json").then((m) => m.default);
export async function builtinPack(loc) {
  const f = PACKS[`./packs/${loc}.json`];
  return f ? await f() : null;
}

/* 开机不用等语言包：用不着语言包（原文），或者存着的译文就是这一版语言包挑出来的 */
export const l10nReady = () => packsFor(chain()).length === 0 || cachedRev() === REV;

/* 用得到的语言包有一门没载上（断网、信号差）就不挑、不存：挑出来的会缺这一门的全部译文，存下去还记成这一版的，
   下次开机当它是齐的，界面就一直是原文；存着的那份（哪怕是上一版语言包挑的）留着接着用，下次开机再载 */
export async function bootL10n() {
  const want = packsFor(chain()).filter((l) => l !== SOURCE);
  const got = await Promise.all(want.map(async (loc) => [loc, await builtinPack(loc)]));
  builtin = got.filter(([, p]) => p).flatMap(([loc, pack]) =>
    Object.entries(pack).map(([domain, entries]) => ({ domain, locale: loc, tier: 4, entries, safe: true, builtin: true, at: 0 })));
  loaded = true;
  apply();
}

/* 社区的语言包可能比内置的先到：内置的还没载完就先记着，载完一起挑，免得拿不全的一份盖掉存着的译文 */
export function setCommunity(layers) { community = layers; if (loaded) apply(); }

function apply() { use(resolve(chain(), [...builtin, ...community], META), { rev: REV }); }
