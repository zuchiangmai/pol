// How 策展's screens are kept: the HTML a box holds, one tag a line, so that
// V0.2's page (its icons drawn from HTML strings) and the page rewritten
// after DeepSeek Harness (drawn by React) are held to the same text. Two
// things are written one way, and neither changes what a person sees:
//
// - React's ids (useId) are numbered by first appearance: the same tree reads the same whatever was drawn before;
// - a style is written `name: value;` each (a string of HTML writes `flex:none`, React `flex: none;`), and `flex: none`
//   as one (happy-dom, the tests' browser, spells what React sets out in its three longhands; a browser keeps it one).

/** A style attribute written one way. */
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
