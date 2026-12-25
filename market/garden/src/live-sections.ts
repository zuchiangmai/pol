import { type DocumentNode, ELEMENT_NODE, type ElementNode, type Node, parse, renderSync, TEXT_NODE, walkSync } from "ultrahtml";
import { hasRetiredBlock, showsLive } from "./live-template.ts";

type Collection = "articles" | "events";
type Titles = Readonly<Record<Collection, string>>;

const ROWS = {
  articles: { gate: "hasArticles", href: "{{&href}}", action: "" },
  events: { gate: "hasEvents", href: "{{&actionHref}}", action: "{{actionLabel}}" },
} as const;

const heading = (field: string) => `<h2 data-bind="profile.${field}">{{profile.${field}}}</h2>`;

const STUDIO_TITLES: Titles = { articles: heading("secArticlesTitle"), events: heading("secEventsTitle") };

const PAGE_TITLES: Titles = {
  articles: '<h2 data-i="[&quot;Articles&quot;,&quot;文章&quot;,&quot;บทความ&quot;]">Articles</h2>',
  events: '<h2 data-i="[&quot;Events&quot;,&quot;活动&quot;,&quot;กิจกรรม&quot;]">Events</h2>',
};

const SECTIONS: Titles = {
  articles:
    '{{#articles}}<a href="{{&href}}" data-open-article="{{id}}"><time>{{date}}</time><h3>{{title}}</h3>{{#hasSummary}}<p>{{summary}}</p>{{/hasSummary}}</a>{{/articles}}',
  events:
    '{{#events}}<a href="{{&actionHref}}"><time>{{date}}</time><h3>{{title}}</h3>{{#hasPlace}}<p>{{place}}</p>{{/hasPlace}}</a>{{/events}}',
};

const SECTION_STYLE = (accent: string) =>
  `<style data-garden-live-style>[data-garden-live]{max-width:780px;margin:32px auto;padding:0 24px}[data-garden-live] h2{margin:0 0 14px;padding-bottom:6px;border-bottom:1px solid rgba(127,127,127,.22);font-size:18px}[data-garden-live]>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}[data-garden-live] a{display:block;padding:16px;border-radius:10px;border:1px solid rgba(127,127,127,.2);color:inherit;text-decoration:none}[data-garden-live] a:hover{border-color:${accent}}[data-garden-live] h3{margin:6px 0;font-size:16px}[data-garden-live] p{margin:0;font-size:13.5px;opacity:.82}[data-garden-live] time{font-size:12px;opacity:.68}</style>`;

const nodesOf = (html: string): Node[] => (parse(html) as DocumentNode).children;

function elementsOf(tree: DocumentNode | ElementNode): ElementNode[] {
  const found: ElementNode[] = [];
  walkSync(tree, (node) => {
    if (node.type === ELEMENT_NODE) found.push(node);
  });
  return found;
}

function reviveRow(row: ElementNode, collection: Collection): void {
  const { href, action } = ROWS[collection];
  const text: Readonly<Record<string, string>> = {
    "data-title": "{{title}}",
    "data-date": "{{date}}",
    "data-summary": "{{summary}}",
    "data-action": action,
  };
  for (const element of elementsOf(row)) {
    const { attributes } = element;
    if (Object.hasOwn(attributes, "data-open")) {
      if (element.name === "button") {
        element.name = "a";
        delete attributes.type;
        attributes.style = `color:inherit;text-decoration:none;${attributes.style ?? ""}`;
      }
      attributes.href = href;
      if (collection === "articles") attributes["data-open-article"] = "{{id}}";
    }
    for (const [name, value] of Object.entries(text)) {
      if (Object.hasOwn(attributes, name)) element.children = nodesOf(value);
    }
  }
}

function reviveSection(section: ElementNode, collection: Collection, titles: Titles): Node[] {
  const elements = elementsOf(section);
  const template = elements.find(({ name }) => name === "template");
  const output = elements.find(({ attributes }) => Object.hasOwn(attributes, "data-output"));
  const { gate } = ROWS[collection];
  delete section.attributes["data-garden-portfolio"];
  delete section.attributes["data-limit"];
  delete section.attributes.hidden;
  section.attributes["data-live-list"] = collection;
  const title = elements.find(({ attributes }) => Object.hasOwn(attributes, "data-collection-title"));
  const [heading] = nodesOf(titles[collection]);
  if (title && heading?.type === ELEMENT_NODE) {
    Object.assign(title.attributes, heading.attributes);
    title.children = heading.children;
  }
  if (template) {
    for (const child of template.children) if (child.type === ELEMENT_NODE) reviveRow(child, collection);
    const rows = [...nodesOf(`{{#${collection}}}`), ...template.children, ...nodesOf(`{{/${collection}}}`)];
    template.children = [];
    if (output) output.children = rows;
    for (const parent of [section, ...elements]) {
      const at = parent.children.indexOf(template);
      if (at >= 0) parent.children.splice(at, 1, ...(output ? [] : rows));
    }
  }
  return [...nodesOf(`{{#${gate}}}`), section, ...nodesOf(`{{/${gate}}}`)];
}

function reviveLists(html: string, titles: Titles): string {
  if (!hasRetiredBlock(html)) return html;
  const tree = parse(html) as DocumentNode;
  const revived = new Set<Collection>();
  const visit = (parent: DocumentNode | ElementNode): void => {
    parent.children = parent.children.flatMap((child: Node): Node[] => {
      if (child.type !== ELEMENT_NODE) return [child];
      const retired = child.attributes["data-garden-portfolio"];
      if (retired === undefined) {
        visit(child);
        return [child];
      }
      const collection = retired === "articles" || retired === "events" ? retired : undefined;
      if (!collection || child.name === "button" || revived.has(collection) || showsLive(html, collection)) return [];
      revived.add(collection);
      return reviveSection(child, collection, titles);
    });
  };
  visit(tree);
  walkSync(tree, (node, parent) => {
    if (node.type !== TEXT_NODE || parent?.type !== ELEMENT_NODE || parent.name.toLowerCase() !== "style") return;
    node.value = node.value.replaceAll("data-garden-portfolio", "data-live-list");
  });
  return renderSync(tree);
}

function addLists(html: string, collections: readonly Collection[], titles: Titles, accent: string): string {
  const missing = collections.filter((collection) => !showsLive(html, collection));
  if (missing.length === 0) return html;
  const tree = parse(html) as DocumentNode;
  const elements = elementsOf(tree);
  const tag = (name: string) => elements.find((element) => element.name.toLowerCase() === name);
  tag("head")?.children.push(...nodesOf(SECTION_STYLE(accent)));
  const parent = tag("main") ?? tag("body") ?? tag("html");
  const footer = parent?.children.findIndex((child) => child.type === ELEMENT_NODE && child.name.toLowerCase() === "footer") ?? -1;
  const sections = missing
    .map((name) => {
      const { gate } = ROWS[name];
      return `{{#${gate}}}<section data-garden-live="${name}">${titles[name]}<div>${SECTIONS[name]}</div></section>{{/${gate}}}`;
    })
    .join("");
  parent?.children.splice(footer < 0 ? parent.children.length : footer, 0, ...nodesOf(sections));
  return renderSync(tree);
}

export function liveTemplate(html: string, collections: readonly Collection[], accent: string): string {
  return addLists(reviveLists(html, STUDIO_TITLES), collections, STUDIO_TITLES, accent);
}

function inertPage(html: string): string {
  const tree = parse(html) as DocumentNode;
  walkSync(tree, (node, parent) => {
    if (node.type === ELEMENT_NODE) {
      for (const [name, value] of Object.entries(node.attributes)) node.attributes[name] = value.replaceAll("{{", "&#123;&#123;");
    }
    if (node.type !== TEXT_NODE) return;
    const code = parent?.type === ELEMENT_NODE && /^(?:script|style)$/i.test(parent.name);
    node.value = node.value.replaceAll("{{", code ? "{ {" : "&#123;&#123;");
  });
  return renderSync(tree);
}

export function livePage(html: string, live: boolean, accent: string): string {
  return addLists(reviveLists(live ? html : inertPage(html), PAGE_TITLES), ["articles"], PAGE_TITLES, accent);
}
