/* 把一个值写成 JSON，键、字符串、数字、身份号、did:key 分别上色 */
import { esc } from "./ui.js";

/* 字符串里的 did:key 按「did / 方法 / 公钥」三段上色，64 位十六进制按指纹上色 */
function stringToken(raw) {
  const inner = raw.slice(1, -1);
  const m = /^did:([a-z0-9]+):(.+)$/.exec(inner);
  if (m) return `<span class="j-s">"<span class="j-did">did</span>:<span class="j-method">${esc(m[1])}</span>:<span class="j-key">${esc(m[2])}</span>"</span>`;
  if (/^[0-9a-f]{64}$/.test(inner)) return `<span class="j-s">"<span class="j-id">${inner}</span>"</span>`;
  return `<span class="j-s">${esc(raw)}</span>`;
}

export function highlight(value) {
  const text = JSON.stringify(value, null, 2) ?? "undefined";
  let out = "", last = 0;
  const re = /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  for (let m; (m = re.exec(text));) {
    out += esc(text.slice(last, m.index));
    if (m[1] && m[2]) out += `<span class="j-k">${esc(m[1])}</span>${m[2]}`;
    else if (m[1]) out += stringToken(m[1]);
    else if (m[3]) out += `<span class="j-b">${m[3]}</span>`;
    else out += `<span class="j-n">${m[4]}</span>`;
    last = re.lastIndex;
  }
  return out + esc(text.slice(last));
}
