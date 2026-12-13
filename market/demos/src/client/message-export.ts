type Table = readonly (readonly string[])[];

function spreadsheetCell(text: string): string {
  const value = text.replace(/[\t\r\n]+/g, " ");
  return /^\s*[=+\-@]/u.test(value) && !/^[+-]?\d+(?:\.\d+)?$/.test(value) ? `'${value}` : value;
}

export function tableCsv(rows: Table): string {
  const cell = (value: string): string => {
    const plain = spreadsheetCell(value);
    return /[",]/.test(plain) ? `"${plain.replaceAll('"', '""')}"` : plain;
  };
  return `\uFEFF${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

export function tableText(rows: Table): string {
  return rows.map((row) => row.map(spreadsheetCell).join("\t")).join("\n");
}

export function tableHtml(rows: Table): string {
  const escapeCell = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const line = (row: readonly string[], tag: "th" | "td"): string =>
    `<tr>${row.map((value) => `<${tag}>${escapeCell(value)}</${tag}>`).join("")}</tr>`;
  const body = rows
    .slice(1)
    .map((row) => line(row, "td"))
    .join("");
  return `<table><thead>${line(rows[0] ?? [], "th")}</thead><tbody>${body}</tbody></table>`;
}

export function downloadMessageFile(name: string, content: string, kind: "md" | "csv"): boolean {
  const type = kind === "csv" ? "text/csv" : "text/markdown";
  const title =
    name
      .replace(/[\\/:*?"<>|\n\r\t]/g, "-")
      .trim()
      .replace(/^\.+/, "")
      .slice(0, 96) || "Demos";
  try {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
    link.href = url;
    link.download = title.toLowerCase().endsWith(`.${kind}`) ? title : `${title}.${kind}`;
    setTimeout(() => URL.revokeObjectURL(url), 2_000);
    link.click();
    return true;
  } catch {
    return false;
  }
}

export function skillMarkdown(skill: { readonly name: string; readonly summary: string; readonly steps: readonly string[] }): string {
  const line = (value: string) => value.replace(/[\s\p{Cc}]+/gu, " ").trim();
  const title = line(skill.name);
  const slug =
    title
      .toLowerCase()
      .replace(/\P{ASCII}/gu, (letter) => `-${letter.codePointAt(0)?.toString(36)}-`)
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 64)
      .replace(/^-|-$/g, "") || "demos-skill";
  return [
    "---",
    `name: ${JSON.stringify(slug)}`,
    `description: ${JSON.stringify(line(skill.summary) || title)}`,
    "---",
    "",
    `# ${title}`,
    "",
    ...skill.steps.map((step, i) => `${i + 1}. ${line(step)}`),
    "",
  ].join("\n");
}
