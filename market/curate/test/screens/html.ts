const styled = (value: string): string =>
  value
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const i = d.indexOf(":");
      return `${d.slice(0, i).trim()}: ${d.slice(i + 1).trim()};`;
    })
    .join(" ")
    .replace("flex-grow: 0; flex-shrink: 0; flex-basis: auto;", "flex: none;");

/** The HTML, in the kept form. */
export function lines(html: string): string {
  const ids = new Map<string, string>();
  const named = html
    .replace(/«r[0-9a-z]+»|_r_[0-9a-z]+_/g, (id) => {
      let n = ids.get(id);
      if (n === undefined) {
        n = `«id${ids.size}»`;
        ids.set(id, n);
      }
      return n;
    })
    .replace(/ style="([^"]*)"/g, (_, value: string) => ` style="${styled(value)}"`);
  return `${named.replace(/></g, ">\n<")}\n`;
}
