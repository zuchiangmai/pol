/* 城邦的插画。每一幅画布 96×96，用作应用图标、应用打开时的呼吸图形。
   颜色取自这座城本身：大理石、陶土、青铜、爱琴海的蓝、橄榄、纸莎草。 */
const MARBLE = "#F2EFE8", MARBLE_SHADE = "#D6CFC2";
const BRONZE = "#C9A45C", BRONZE_DARK = "#8C6A2E";
const CLAY = "#C8643C", CLAY_DARK = "#9E4526", CLAY_LIGHT = "#E39A6B";
const SEA = "#2E6FA6", SEA_LIGHT = "#9CC3E6";
const OLIVE = "#6B7F3A", OLIVE_LIGHT = "#B8C98A";
const PAPYRUS = "#EFE3C4", PAPYRUS_SHADE = "#CDB88A", WOOD = "#6E5230";
const svg = (inner) => `<svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;

/* 一排柱子：x 从 x0 起，每根宽 w、间距 gap */
const columns = (x0, y, h, n, w, gap, fill, flute) => Array.from({ length: n }, (_, i) => {
  const x = x0 + i * (w + gap);
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>` + (flute ? `<rect x="${x + w / 2 - 0.6}" y="${y + 2}" width="1.2" height="${h - 4}" fill="${flute}" opacity=".7"/>` : "");
}).join("");

/* 剧场的看台：以 (48,60) 为心的一段段圆弧，从 170° 绕过顶上到 370°，比半圆多一点 */
const at = (r, deg) => [48 + r * Math.cos((deg * Math.PI) / 180), 60 + r * Math.sin((deg * Math.PI) / 180)].map((v) => v.toFixed(1)).join(" ");
const tier = (r, fill) => `<path d="M${at(r, 170)}A${r} ${r} 0 1 1 ${at(r, 370)}" fill="none" stroke="${fill}" stroke-width="6.5"/>`;
/* 广场上围成一圈的人：以 (48,48) 为心、半径 r 的一圈 n 个圆点，从左下绕过顶上到右下，正下方留一个口子 */
const crowd = (r, n, size, fills) => Array.from({ length: n }, (_, i) => {
  const a = ((115 + (i * 310) / (n - 1)) * Math.PI) / 180;
  return `<circle cx="${(48 + r * Math.cos(a)).toFixed(1)}" cy="${(48 + r * Math.sin(a)).toFixed(1)}" r="${size}" fill="${fills[i % fills.length]}"/>`;
}).join("");
const aisle = (deg) => `<path d="M${at(15, deg)}L${at(42, deg)}" style="stroke:var(--c,#4E1F2B)" stroke-width="2.2"/>`;

/* 蛇：深色的描边加浅色的身子 */
const snake = (d) => `<path d="${d}" fill="none" stroke="${OLIVE}" stroke-width="9" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${OLIVE_LIGHT}" stroke-width="5.4" stroke-linecap="round"/>`;
const snakeBack1 = "M69 66C60 56 36 61 27 52", snakeBack2 = "M69 38C60 28 38 34 29 26";
const snakeFront1 = "M27 80C38 70 58 76 69 66", snakeFront2 = "M27 52C38 42 58 48 69 38";

const rod = () =>
    `<ellipse cx="48" cy="87" rx="26" ry="3.5" fill="#000" opacity=".3"/>` +
    [snakeBack1, snakeBack2].map(snake).join("") +
    `<rect x="44.5" y="14" width="7" height="72" rx="3.5" fill="${PAPYRUS}"/><rect x="48.8" y="16" width="2.2" height="68" rx="1.1" fill="${PAPYRUS_SHADE}"/>` +
    `<rect x="42" y="10" width="12" height="6" rx="3" fill="${BRONZE}"/><rect x="42" y="12.5" width="12" height="2" fill="${BRONZE_DARK}" opacity=".5"/>` +
    `<rect x="43" y="82" width="10" height="4" rx="2" fill="${BRONZE_DARK}"/>` +
    [snakeFront1, snakeFront2, "M29 26C22 22 24 12 34 12"].map(snake).join("") +
    `<circle cx="36" cy="12.5" r="5" fill="${OLIVE_LIGHT}" stroke="${OLIVE}" stroke-width="2"/><circle cx="37.6" cy="11" r="1.3" fill="#23201C"/>` +
    `<path d="M40.5 13.5l5 1.2m-5-1.2l4.5 2.4" stroke="${CLAY}" stroke-width="1.3" stroke-linecap="round"/>`;

const ICONS = {
  /* 布告栏：雅典集市里的名祖英雄纪念碑（Eponymous Heroes）。部落英雄的铜像立在长长的石基上，石基前挂着刷白的木板（leukomata），
     待议的法案、征召名单、诉讼都贴在这里，路过的人都看得到 */
  heroes: svg(
    `<ellipse cx="48" cy="86" rx="38" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="10" y="62" width="76" height="22" rx="2" fill="${MARBLE_SHADE}"/><rect x="10" y="59" width="76" height="5" rx="1.5" fill="${MARBLE}"/>` +
    [16, 29, 42, 55, 68].map((x) => `<circle cx="${x + 6}" cy="27" r="3.4" fill="${BRONZE}"/><rect x="${x + 3}" y="31" width="6" height="28" rx="2.5" fill="${BRONZE_DARK}"/>`).join("") +
    `<rect x="24" y="43" width="48" height="35" rx="2" fill="${WOOD}"/><rect x="27" y="46" width="42" height="29" fill="#FBF8F0"/>` +
    [53, 59, 65, 71].map((y, i) => `<rect x="31" y="${y}" width="${i % 2 ? 24 : 34}" height="2.4" rx="1.2" fill="${CLAY}" opacity=".85"/>`).join("") +
    `<circle cx="48" cy="49" r="2" fill="${CLAY_DARK}"/>`
  ),

  /* 助手：雅典替人写诉状的书记（logographos）。一卷纸莎草写着几行字、末尾留一格待签（虚线框），一支青铜笔，一只陶土墨壶。
     写的是他，签的是本人 */
  logographos: svg(
    `<ellipse cx="48" cy="87" rx="34" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="14" y="17" width="50" height="64" fill="${PAPYRUS}"/>` +
    `<rect x="54" y="17" width="10" height="64" fill="${PAPYRUS_SHADE}" opacity=".35"/>` +
    `<rect x="10" y="12" width="58" height="9" rx="4.5" fill="${PAPYRUS_SHADE}"/>` +
    `<rect x="10" y="12" width="58" height="3.6" rx="1.8" fill="${PAPYRUS}" opacity=".7"/>` +
    `<rect x="10" y="77" width="58" height="9" rx="4.5" fill="${PAPYRUS_SHADE}"/>` +
    `<rect x="10" y="77" width="58" height="3.6" rx="1.8" fill="${PAPYRUS}" opacity=".7"/>` +
    [29, 36, 43, 50].map((y, i) => `<rect x="21" y="${y}" width="${[36, 30, 34, 22][i]}" height="2.6" rx="1.3" fill="#5A4331" opacity=".85"/>`).join("") +
    `<rect x="21" y="59" width="27" height="11" rx="2" fill="none" stroke="${CLAY}" stroke-width="1.8" stroke-dasharray="3.2 2.4"/>` +
    `<path d="M79 71L89 24" stroke="${BRONZE}" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M86.2 37.2l1.2-5.6" stroke="${BRONZE_DARK}" stroke-width="4.4"/>` +
    `<path d="M89 24l1.1-5" stroke="${BRONZE_DARK}" stroke-width="2.4" stroke-linecap="round"/>` +
    `<path d="M70 73h17l-2.2 12H72.2z" fill="${CLAY}"/>` +
    `<rect x="68.5" y="69.5" width="20" height="4.6" rx="2" fill="${CLAY_DARK}"/>` +
    `<ellipse cx="78.5" cy="70.4" rx="5.2" ry="1.3" fill="#2A1C12"/>`
  ),
  /* 身份：一枚印戒按在蜡上。印就是本人，验印只靠数学 */
  seal: svg(
    `<path d="M48 36c7 0 9-5 15-3s5 8 9 12 1 9 1 13-4 8-7 11-8 3-12 6-10 2-15 0-8-6-12-9-5-8-5-13 2-9 4-13 5-8 10-9 7 2 12 2z" fill="${CLAY}"/>` +
    `<circle cx="48" cy="60" r="16" fill="${CLAY_DARK}"/>` +
    `<circle cx="48" cy="60" r="11.5" fill="none" stroke="${CLAY_LIGHT}" stroke-width="1.6" opacity=".8"/>` +
    `<path d="M48 52a4.5 4.5 0 0 1 2.2 8.4l1.6 7.1h-7.6l1.6-7.1A4.5 4.5 0 0 1 48 52z" fill="${CLAY_LIGHT}"/>` +
    `<ellipse cx="66" cy="22" rx="13" ry="8" fill="none" stroke="${BRONZE}" stroke-width="5"/>` +
    `<ellipse cx="58.5" cy="29.5" rx="7" ry="5" transform="rotate(-24 58.5 29.5)" fill="${BRONZE_DARK}"/>` +
    `<ellipse cx="58" cy="29" rx="4.2" ry="2.8" transform="rotate(-24 58 29)" fill="${BRONZE}"/>`
  ),

  /* 护照：一本属于持有人的小册子，盖着各座城的签证 */
  passport: svg(
    `<rect x="22" y="12" width="48" height="68" rx="6" fill="#152C50"/>` +
    `<rect x="26" y="12" width="3" height="68" fill="#10223F"/>` +
    `<circle cx="48" cy="38" r="11" fill="none" stroke="${BRONZE}" stroke-width="2"/>` +
    `<path d="M42 44V33M46 44V33M50 44V33M54 44V33M40.5 32h15l-7.5-4.5z" stroke="${BRONZE}" stroke-width="1.8" fill="none" stroke-linejoin="round"/>` +
    `<rect x="36" y="56" width="24" height="2.4" rx="1.2" fill="${BRONZE}" opacity=".85"/>` +
    `<g opacity=".92"><circle cx="66" cy="68" r="12" fill="none" stroke="${CLAY_LIGHT}" stroke-width="3"/><circle cx="66" cy="68" r="6.5" fill="${CLAY_LIGHT}" opacity=".55"/></g>` +
    `<g opacity=".85" transform="rotate(-14 74 50)"><rect x="64" y="44" width="20" height="12" rx="2.5" fill="none" stroke="${OLIVE_LIGHT}" stroke-width="2.6"/><rect x="68" y="48.5" width="12" height="3" rx="1.5" fill="${OLIVE_LIGHT}"/></g>`
  ),

  /* 大使馆：卫城。山上一圈城墙、一座神庙，山脚的橄榄是雅典的树；协调者在这里接纳新的居民，也在这里审城的活动 */
  acropolis: svg(
    `<path d="M4 86C14 72 20 60 32 56h32c12 4 18 16 28 30z" fill="${OLIVE}"/>` +
    `<path d="M64 56c12 4 18 16 28 30H74c-2-12-5-22-10-30z" fill="${OLIVE_LIGHT}" opacity=".3"/>` +
    `<rect x="24" y="50" width="48" height="9" fill="${MARBLE_SHADE}"/>` +
    [24, 33, 42, 51, 60, 68].map((x) => `<rect x="${x}" y="46" width="4" height="4" fill="${MARBLE_SHADE}"/>`).join("") +
    `<path d="M44 59v-5a4 4 0 0 1 8 0v5z" fill="${BRONZE_DARK}"/>` +
    `<rect x="30" y="42" width="36" height="4" fill="${MARBLE}"/>` +
    columns(32.5, 30, 12, 5, 3, 4.25, MARBLE, null) +
    `<rect x="31" y="27" width="34" height="3" fill="${MARBLE}"/>` +
    `<path d="M31 27L48 16L65 27z" fill="${CLAY}"/><path d="M48 16L65 27H54z" fill="${CLAY_DARK}" opacity=".5"/>` +
    [[16, 74], [80, 76]].map(([x, y]) => `<rect x="${x - 1}" y="${y}" width="2" height="7" fill="${WOOD}"/><ellipse cx="${x}" cy="${y - 1}" rx="7" ry="4.5" fill="${OLIVE_LIGHT}"/>`).join("")
  ),

  /* 策展：画廊（pinakotheke，卫城山门边上挂画的那间）。城挑出来给大家看的，挂在这面墙上 */
  pinakotheke: svg(
    `<rect x="10" y="78" width="76" height="6" rx="2" fill="${MARBLE_SHADE}"/>` +
    `<rect x="14" y="32" width="68" height="46" fill="${MARBLE}"/>` +
    `<path d="M10 30L48 12L86 30z" fill="${CLAY}"/><path d="M48 12L86 30H64z" fill="${CLAY_DARK}" opacity=".5"/>` +
    `<rect x="12" y="29" width="72" height="4" fill="${MARBLE_SHADE}"/>` +
    `<rect x="19" y="40" width="28" height="32" rx="1.5" fill="${BRONZE}"/><rect x="22" y="43" width="22" height="26" fill="${SEA}"/>` +
    `<path d="M22 61c4-5 8-5 12-1s7 3 10 0v9H22z" fill="${SEA_LIGHT}"/><circle cx="37" cy="50" r="3" fill="${PAPYRUS}"/>` +
    `<rect x="52" y="44" width="25" height="23" rx="1.5" fill="${BRONZE}"/><rect x="55" y="47" width="19" height="17" fill="${CLAY_LIGHT}"/>` +
    `<path d="M55 64l6-8 4 4 3-3 6 7z" fill="${CLAY_DARK}"/>` +
    `<rect x="58" y="70" width="13" height="2.4" rx="1.2" fill="${BRONZE_DARK}" opacity=".7"/>`
  ),

  /* Social Layer：三层叠着的石板。城的日历发到外面、外面的挑进来，一层压着一层（不用那边的标志） */
  layers: svg(
    `<path d="M48 18L80 34L48 50L16 34z" fill="${MARBLE}"/>` +
    `<path d="M16 46L48 62L80 46" fill="none" stroke="${SEA_LIGHT}" stroke-width="6" stroke-linejoin="round"/>` +
    `<path d="M16 58L48 74L80 58" fill="none" stroke="${SEA}" stroke-width="6" stroke-linejoin="round"/>` +
    `<path d="M48 18L80 34L48 50z" fill="${MARBLE_SHADE}" opacity=".6"/>`
  ),

  /* 友人：符契。一件信物掰成两半，两家各执一半，合得上就认得 */
  symbolon: svg(
    `<ellipse cx="48" cy="80" rx="26" ry="4" fill="#0E4744" opacity=".45"/>` +
    `<path d="M44 20a28 28 0 0 0 0 56l-5-8 6-6-7-7 6-7-6-7 7-7-5-7z" fill="${BRONZE}" transform="translate(-4 0)"/>` +
    `<path d="M50 20a28 28 0 0 1 0 56l-5-8 6-6-7-7 6-7-6-7 7-7-5-7z" fill="${MARBLE}" transform="translate(4 0)"/>` +
    `<circle cx="28" cy="48" r="5" fill="${BRONZE_DARK}" opacity=".6"/>` +
    `<circle cx="68" cy="48" r="5" fill="${MARBLE_SHADE}"/>`
  ),

  /* 档案馆：一格一格放着卷轴的档案柜 */
  shelves: svg(
    `<rect x="14" y="14" width="68" height="68" rx="4" fill="${WOOD}"/>` +
    [0, 1, 2].map((r) => [0, 1, 2].map((c) => {
      const x = 19 + c * 21, y = 19 + r * 21;
      const n = (r * 3 + c) % 3 === 1 ? 2 : 3;
      const ends = n === 3 ? [[x + 5, y + 12], [x + 11, y + 12], [x + 8, y + 6]] : [[x + 6, y + 12], [x + 12, y + 12]];
      return `<rect x="${x}" y="${y}" width="16" height="16" fill="#4A3620"/>` +
        ends.map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="3.4" fill="${PAPYRUS}"/><circle cx="${cx}" cy="${cy}" r="1.2" fill="${PAPYRUS_SHADE}"/>`).join("");
    }).join("")).join("") +
    `<rect x="54" y="61" width="26" height="7" rx="3.5" fill="${PAPYRUS}" transform="rotate(-8 67 64)"/>` +
    `<rect x="74" y="58" width="6" height="7" rx="1.5" fill="${CLAY}" transform="rotate(-8 77 61)"/>`
  ),

  /* 工坊（以前叫集市）用的图，画的还是柱廊：柱廊下一间间作坊，做的人把东西摆出来，拿的人自己查验 */
  stoa: svg(
    `<rect x="10" y="22" width="76" height="8" rx="1.5" fill="${MARBLE}"/>` +
    `<rect x="12" y="30" width="72" height="3" fill="${MARBLE_SHADE}"/>` +
    columns(15, 33, 32, 7, 5, 5.2, MARBLE, MARBLE_SHADE) +
    `<rect x="10" y="65" width="76" height="4" fill="${MARBLE}"/><rect x="7" y="69" width="82" height="4" fill="${MARBLE_SHADE}"/>` +
    `<path d="M20 78h18l-3 6H23z" fill="${OLIVE}"/><path d="M20 78h18" stroke="${OLIVE_LIGHT}" stroke-width="2"/>` +
    `<path d="M58 78h18l-3 6H61z" fill="${SEA}"/><path d="M58 78h18" stroke="${SEA_LIGHT}" stroke-width="2"/>` +
    `<circle cx="29" cy="75" r="2.6" fill="${BRONZE}"/><circle cx="67" cy="75" r="2.6" fill="${PAPYRUS}"/>`
  ),

  /* 日志：刻在石上的记录，立在公共场所，谁都能读、能核对 */
  stele: svg(
    `<ellipse cx="48" cy="84" rx="28" ry="4" fill="#9AA5AE" opacity=".5"/>` +
    `<path d="M26 82V26c0-8 10-14 22-14s22 6 22 14v56z" fill="${MARBLE}"/>` +
    `<path d="M62 82V26c0-6-4-10-10-12 10 1 18 6 18 12v56z" fill="${MARBLE_SHADE}"/>` +
    [30, 37, 44, 51, 58].map((y, i) => `<rect x="33" y="${y}" width="${i % 2 ? 22 : 28}" height="2.6" rx="1.3" fill="#8E99A3"/>`).join("") +
    `<circle cx="48" cy="70" r="6.5" fill="${CLAY}"/><circle cx="48" cy="70" r="3.4" fill="none" stroke="${CLAY_LIGHT}" stroke-width="1.4"/>` +
    `<rect x="20" y="80" width="56" height="5" rx="1.5" fill="#B9C1C7"/>`
  ),

  /* 活动：剧场（公民大会后来也在剧场里开），右上角是入口领的那枚筹码，凭它证明到过场 */
  theatre: svg(
    tier(38, MARBLE) + tier(29.5, "#E4DDD0") + tier(21, MARBLE_SHADE) +
    [212, 248, 292, 328].map(aisle).join("") +
    `<circle cx="48" cy="64" r="8" fill="${PAPYRUS}"/><circle cx="48" cy="64" r="3" fill="${CLAY}"/>` +
    `<rect x="20" y="73" width="56" height="3" fill="${MARBLE}"/><rect x="23" y="76" width="50" height="7" fill="${MARBLE_SHADE}"/>` +
    [30, 40, 52, 62].map((x) => `<rect x="${x}" y="76" width="3" height="7" fill="${MARBLE}"/>`).join("") +
    `<circle cx="80" cy="17" r="8.5" fill="${BRONZE}"/><circle cx="80" cy="17" r="5.5" fill="none" stroke="${BRONZE_DARK}" stroke-width="1.6"/>` +
    `<path d="M77.5 17h5M80 14.5v5" stroke="${BRONZE_DARK}" stroke-width="1.6" stroke-linecap="round"/>`
  ),

  /* 回声：厄庇道鲁斯剧场。台上的一句话，最后一排也听得见：看台上一圈圈落着点，越往外越晚 */
  echo: svg(
    tier(38, MARBLE) + tier(29.5, "#E4DDD0") + tier(21, MARBLE_SHADE) +
    [[21, 200, BRONZE], [21, 236, BRONZE], [21, 270, BRONZE], [21, 304, BRONZE], [21, 340, BRONZE],
      [29.5, 214, CLAY], [29.5, 252, SEA], [29.5, 282, SEA], [29.5, 318, SEA],
      [38, 196, CLAY], [38, 228, SEA_LIGHT], [38, 262, SEA], [38, 292, SEA_LIGHT], [38, 336, SEA]]
      .map(([r, d, c], i) => { const [x, y] = at(r, d).split(" "); return `<circle cx="${x}" cy="${y}" r="${i % 4 === 1 ? 3.4 : 2.4}" fill="${c}"/>`; }).join("") +
    `<circle cx="48" cy="64" r="8" fill="${PAPYRUS}"/><circle cx="48" cy="64" r="3" fill="${CLAY}"/>` +
    `<rect x="20" y="73" width="56" height="3" fill="${MARBLE}"/><rect x="23" y="76" width="50" height="7" fill="${MARBLE_SHADE}"/>`
  ),

  /* 园地：城外自家的一块地。矮石墙围着，墙上留个口；翻过的土上一行行新苗，墙里一棵橄榄树（上一版叫「门」，再早叫「灯」） */
  garden: svg(
    `<ellipse cx="48" cy="85" rx="36" ry="4" fill="${BRONZE_DARK}" opacity=".35"/>` +
    `<path d="M22 46H74L86 78H10z" fill="${WOOD}"/><path d="M74 46L86 78H72z" fill="#000" opacity=".12"/>` +
    [[54, [30, 42, 54, 66]], [64, [24, 38, 52, 66]], [74, [18, 34, 50, 66]]].map(([y, xs], i) =>
      `<path d="M${22 - i * 5} ${y + 1.5}H${74 + i * 5}" stroke="${CLAY_DARK}" stroke-width="1.4" opacity=".6"/>` +
      xs.map((x) => `<path d="M${x} ${y}c-3.5-.6-5-3.6-4.6-6.6 3 .4 4.6 3.4 4.6 6.6zM${x} ${y}c3.5-.6 5-3.6 4.6-6.6-3 .4-4.6 3.4-4.6 6.6z" fill="${OLIVE_LIGHT}"/>`).join("")).join("") +
    `<path d="M70 48c0-8 1-15-1-22h5c-1 7 0 14 1 22z" fill="${WOOD}"/>` +
    `<circle cx="71" cy="22" r="11" fill="${OLIVE}"/><circle cx="61" cy="27" r="7.5" fill="${OLIVE}"/><circle cx="81" cy="28" r="7" fill="${OLIVE}"/>` +
    `<circle cx="67" cy="18" r="4" fill="${OLIVE_LIGHT}" opacity=".7"/><circle cx="58.5" cy="25" r="2.4" fill="${OLIVE_LIGHT}" opacity=".7"/>` +
    `<rect x="8" y="76" width="32" height="9" rx="1" fill="${MARBLE}"/><rect x="56" y="76" width="32" height="9" rx="1" fill="${MARBLE}"/>` +
    `<path d="M8 80.5H40M56 80.5H88M18 76v4.5M30 76v4.5M24 80.5V85M66 76v4.5M78 76v4.5M72 80.5V85" stroke="${MARBLE_SHADE}" stroke-width="1.2"/>` +
    `<rect x="38" y="72" width="4" height="13" rx="1" fill="${MARBLE_SHADE}"/><rect x="54" y="72" width="4" height="13" rx="1" fill="${MARBLE_SHADE}"/>`
  ),

  /* 现场：普尼克斯山上的讲坛（bema），公民大会上谁都能上去说话；旁边一个问号，是台下递上来的问题 */
  bema: svg(
    `<ellipse cx="48" cy="85" rx="32" ry="4" fill="#000" opacity=".3"/>` +
    `<rect x="16" y="70" width="64" height="13" fill="${MARBLE_SHADE}"/><rect x="24" y="60" width="48" height="10" fill="${MARBLE}"/><rect x="32" y="52" width="32" height="8" fill="${MARBLE_SHADE}"/>` +
    `<circle cx="44" cy="33" r="6.5" fill="${CLAY_LIGHT}"/><path d="M35 52c0-9 4-12.5 9-12.5s9 3.5 9 12.5z" fill="${CLAY}"/>` +
    `<path d="M52 42l9-9" stroke="${CLAY}" stroke-width="4.5" stroke-linecap="round"/>` +
    `<path d="M64 12h18a4 4 0 0 1 4 4v12a4 4 0 0 1-4 4h-9l-6 6v-6h-3a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4z" fill="#F2C14E"/>` +
    `<path d="M70.5 18.5a3.2 3.2 0 1 1 4.6 2.9c-1 .5-1.4 1.1-1.4 2.2" fill="none" stroke="#23201C" stroke-width="2.2" stroke-linecap="round"/><circle cx="73.7" cy="27.3" r="1.3" fill="#23201C"/>`
  ),

  /* 录制：书记官的蜡板和笔。公民大会上说过的话，他记下来，后来刻上石碑；角上的红点是正在录 */
  tablet: svg(
    `<ellipse cx="44" cy="86" rx="28" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="16" y="22" width="52" height="62" rx="4" fill="${WOOD}"/><rect x="21" y="27" width="42" height="52" rx="2" fill="#3A2A1A"/>` +
    [36, 44, 52, 60, 68].map((y, i) => `<rect x="26" y="${y}" width="${i % 2 ? 22 : 30}" height="2.6" rx="1.3" fill="${BRONZE}" opacity=".85"/>`).join("") +
    `<path d="M58 80L83 31" stroke="${BRONZE}" stroke-width="4.2" stroke-linecap="round"/><path d="M83 31l2.2-6" stroke="${BRONZE_DARK}" stroke-width="3" stroke-linecap="round"/>` +
    `<circle cx="76" cy="16" r="8.5" fill="#E5483B"/><circle cx="76" cy="16" r="3.5" fill="#FF8A80"/>`
  ),

  /* 播客：传令官的号角（salpinx）。城里有事，传令官吹号、高声宣读，远处的人也听得到 */
  salpinx: svg(
    `<ellipse cx="46" cy="84" rx="30" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="12" y="45" width="40" height="7" rx="3.5" fill="${BRONZE_DARK}"/><circle cx="13" cy="48.5" r="5" fill="${BRONZE_DARK}"/>` +
    `<path d="M50 44.5C57 42 62 35 66 28V69C62 62 57 55 50 52.5Z" fill="${BRONZE}"/><ellipse cx="66" cy="48.5" rx="3.6" ry="20.5" fill="${BRONZE_DARK}"/>` +
    `<path d="M75 37Q81 48.5 75 60" stroke="${SEA}" stroke-width="3.6" fill="none" stroke-linecap="round"/>` +
    `<path d="M82 29Q92 48.5 82 68" stroke="${SEA_LIGHT}" stroke-width="3.6" fill="none" stroke-linecap="round"/>`
  ),

  /* 在地传输：火炬接力（lampadedromia）。雅典的节庆上一棒棒当面把火交到下一个人手里，火不能灭 */
  lampas: svg(
    `<ellipse cx="48" cy="86" rx="30" ry="3.5" fill="#000" opacity=".3"/>` +
    `<path d="M26 82L44 44" stroke="${WOOD}" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="M70 82L52 44" stroke="${WOOD}" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="M40 46h16l-2.5 6h-11z" fill="${BRONZE}"/><rect x="39" y="42" width="18" height="4.5" rx="1.5" fill="${BRONZE_DARK}"/>` +
    `<path d="M48 10c9 9 13 16 10 23-2 5-6 8-10 8s-9-3-10-8c-1-5 2-8 4-10 0 4 2 6 4 6-2-6 0-12 2-19z" fill="#E5483B"/>` +
    `<path d="M48 22c5 5 7 10 5 14-1 3-3 4-5 4s-4-1-5-4c-1-3 1-5 2-6 0 2 1 3 2 3-1-4 0-7 1-11z" fill="#F2C14E"/>` +
    `<circle cx="22" cy="80" r="4.5" fill="${CLAY_LIGHT}"/><circle cx="74" cy="80" r="4.5" fill="${CLAY_LIGHT}"/>`
  ),

  /* 水钟：漏壶（klepsydra）。雅典的法庭上给发言计时：上面的陶壶从底下的小嘴往下漏，漏完就该停了 */
  clepsydra: svg(
    `<ellipse cx="50" cy="87" rx="30" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="17" y="44" width="4" height="41" rx="1" fill="${WOOD}"/><rect x="39" y="44" width="4" height="16" rx="1" fill="${WOOD}"/><rect x="13" y="41" width="34" height="4.5" rx="1.5" fill="${WOOD}"/>` +
    `<path d="M17 17h26l-2.5 4.5c3.5 3.5 5 8 4 13-1.5 5-6 7.5-12.5 7.5s-11-2.5-12.5-7.5c-1-5 .5-9.5 4-13z" fill="${CLAY}"/>` +
    `<rect x="15" y="13" width="30" height="5" rx="2.5" fill="${CLAY_DARK}"/>` +
    `<path d="M20 29.5c4 1.6 16 1.6 20 0" stroke="${SEA_LIGHT}" stroke-width="3" stroke-linecap="round"/>` +
    `<path d="M22.5 22.5h4M22.5 25.5h4" stroke="${MARBLE}" stroke-width="1.4" stroke-linecap="round" opacity=".85"/>` +
    `<path d="M40 38.5l7.5 3.5" stroke="${CLAY_DARK}" stroke-width="3.2" stroke-linecap="round"/>` +
    `<path d="M48.5 43.5c1.5 5.5 3 11 5 17" stroke="${SEA}" stroke-width="2.2" stroke-linecap="round" fill="none"/>` +
    `<circle cx="54" cy="63" r="1.4" fill="${SEA_LIGHT}"/>` +
    `<path d="M44 61h26l-1.5 3.5c5 2.5 8 7 8 12 0 6-6.5 9-15.5 9s-15.5-3-15.5-9c0-5 3-9.5 8-12z" fill="${CLAY_LIGHT}"/>` +
    `<rect x="42" y="58" width="30" height="4.5" rx="2.2" fill="${CLAY}"/>` +
    `<path d="M47 72c5 1.8 15 1.8 20 0" stroke="${SEA}" stroke-width="3" stroke-linecap="round"/>`
  ),

  /* 健康：阿斯克勒庇俄斯的蛇杖（Asklēpios）。希腊的医神，杖上缠着一条蛇；病人睡在他的神庙里求医。
     蛇绕杖两圈，背面的两段先画、杖盖在上面，正面的两段后画，才看得出是缠着杖的 */
  asklepios: svg(rod()),

  /* 健康服务台：书记官的登记板，上面印着一张待扫的二维码，几行记录；右下角别一枚「STAFF」的工牌，说明这是内部员工用的。
     图案不用健康的蛇杖，免得在工坊里装错 */
  deskStaff: svg(
    `<ellipse cx="46" cy="87" rx="30" ry="3.5" fill="#000" opacity=".3"/>` +
    `<rect x="12" y="14" width="58" height="70" rx="5" fill="${PAPYRUS}" stroke="${PAPYRUS_SHADE}" stroke-width="2"/>` +
    `<rect x="26" y="7" width="30" height="12" rx="4" fill="${BRONZE}" stroke="${BRONZE_DARK}" stroke-width="2"/><circle cx="41" cy="13" r="2.4" fill="${BRONZE_DARK}"/>` +
    [[20, 26], [37, 26], [20, 43]].map(([x, y]) => `<rect x="${x}" y="${y}" width="14" height="14" rx="2" fill="${WOOD}"/><rect x="${x + 3.5}" y="${y + 3.5}" width="7" height="7" rx="1" fill="${PAPYRUS}"/><rect x="${x + 5.5}" y="${y + 5.5}" width="3" height="3" fill="${WOOD}"/>`).join("") +
    `<rect x="38" y="44" width="5" height="5" fill="${WOOD}"/><rect x="45" y="51" width="5" height="5" fill="${WOOD}"/><rect x="38" y="51" width="5" height="5" fill="${WOOD}"/>` +
    `<rect x="20" y="62" width="34" height="3" rx="1.5" fill="${PAPYRUS_SHADE}"/><rect x="20" y="69" width="22" height="3" rx="1.5" fill="${PAPYRUS_SHADE}"/>` +
    `<rect x="46" y="66" width="46" height="22" rx="11" fill="${BRONZE}" stroke="${BRONZE_DARK}" stroke-width="2"/>` +
    `<text x="69" y="80.8" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="10.5" font-weight="800" letter-spacing=".4" fill="#2A1F0A">STAFF</text>`
  ),

  /* 睡眠：卧榻（klinē）。希腊人睡觉、宴饮都躺在这种高脚卧榻上，一头翘起来枕着 */
  kline: svg(
    `<circle cx="71" cy="19" r="10" fill="#F3D98B"/><circle cx="76.5" cy="14.5" r="9" style="fill:var(--c,#1C2541)"/>` +
    `<circle cx="22" cy="16" r="1.6" fill="#F3D98B" opacity=".85"/><circle cx="46" cy="24" r="1.2" fill="#F3D98B" opacity=".6"/><circle cx="86" cy="40" r="1.2" fill="#F3D98B" opacity=".55"/>` +
    `<ellipse cx="48" cy="86" rx="34" ry="3.5" fill="#000" opacity=".3"/>` +
    `<path d="M13 62V43c0-5.5 4-9 9-9h3c3.5 0 4.5 3.5 2 5.5-2.5 2-4.5 3.5-4.5 8V62z" fill="${WOOD}"/>` +
    `<rect x="13" y="51" width="70" height="10" rx="3.5" fill="${MARBLE}"/>` +
    `<ellipse cx="30" cy="49" rx="9.5" ry="5.2" fill="${PAPYRUS}"/><path d="M22 49.5c5 1.6 11 1.6 16 0" stroke="${PAPYRUS_SHADE}" stroke-width="1.3" fill="none"/>` +
    `<path d="M43 48h37a4 4 0 0 1 4 4v14h-7v-6H43z" fill="${CLAY}"/><path d="M43 54h41" stroke="${BRONZE}" stroke-width="1.6"/>` +
    `<rect x="11" y="60" width="74" height="5" rx="2" fill="${WOOD}"/>` +
    `<rect x="16" y="65" width="5" height="17" rx="1.2" fill="${WOOD}"/><rect x="75" y="65" width="5" height="17" rx="1.2" fill="${WOOD}"/>` +
    `<ellipse cx="18.5" cy="71" rx="4" ry="2.2" fill="${BRONZE}"/><ellipse cx="77.5" cy="71" rx="4" ry="2.2" fill="${BRONZE}"/>` +
    `<rect x="14.5" y="80" width="8" height="3" rx="1" fill="${BRONZE_DARK}"/><rect x="73.5" y="80" width="8" height="3" rx="1" fill="${BRONZE_DARK}"/>`
  ),

  /* 广场：雅典集市正中的圆场（orchestra）。剧场建起来以前，歌队在这块平地上表演，人围在四周看。
     从上往下看：一块大理石的圆地，外面站着两圈人，正下方空着的是进场的路 */
  orchestra: svg(
    `<circle cx="48" cy="48" r="17" fill="${MARBLE}"/><circle cx="48" cy="48" r="10.5" fill="none" stroke="${MARBLE_SHADE}" stroke-width="2"/>` +
    crowd(27, 11, 4.2, [CLAY_LIGHT, PAPYRUS, BRONZE, SEA_LIGHT, OLIVE_LIGHT]) +
    crowd(38, 15, 3.6, [PAPYRUS, SEA_LIGHT, CLAY_LIGHT, OLIVE_LIGHT, BRONZE, MARBLE])
  ),

  /* 市政厅：圆厅。轮值的人日夜在这里值守，标准度量衡也放在这里 */
  tholos: svg(
    `<path d="M48 14L80 38H16z" fill="${CLAY}"/>` +
    `<path d="M48 14L80 38H56z" fill="${CLAY_DARK}" opacity=".55"/>` +
    `<rect x="16" y="38" width="64" height="5" fill="${MARBLE}"/>` +
    columns(20, 43, 28, 6, 5, 6, MARBLE, MARBLE_SHADE) +
    `<rect x="14" y="71" width="68" height="4" fill="${MARBLE}"/><rect x="10" y="75" width="76" height="5" fill="${MARBLE_SHADE}"/>` +
    `<circle cx="48" cy="28" r="3" fill="${BRONZE}"/>`
  ),
};

/* 插画按名字取。应用清单里写 art: "stoa" 这样的名字，桌面照着画图标，不需要先运行应用的代码。 */
export const art = (name) => ICONS[name] || ICONS.tholos;
