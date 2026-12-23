import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  type AstNode,
  collectImportedBindings,
  lineColOf,
  memberPropName,
  parseModule,
  staticStringValue,
  unwrapExpr,
  walkAst,
} from "./ast.ts";
import { auditCssTokens, CSS_EXEMPT_FILE, type CssExempt, listCssAt, scanCssBaseline } from "./css-audit.ts";
import { auditEnglishPack, hasBareHanInComponent } from "./i18n-audit.ts";

export type { CssExempt };

const EXEMPT_FILE = "scripts/check-ui-exempt.json";

export interface Exempt {
  readonly file: string;
  readonly rule: string;
  readonly why: string;
  readonly was?: string | readonly string[];
}

interface Source {
  readonly path: string;
  readonly text: string;
  readonly style?: boolean;
  ast?: AstNode | null;
}

interface Rule {
  readonly id: string;
  readonly item: string;
  readonly says: string;
  readonly fix: string;
  readonly applies: (path: string) => boolean;
  readonly breaks: (source: Source, all: readonly Source[]) => boolean;
  readonly styles?: boolean;
}

const inClient = (path: string): boolean => /^(market|packages)\/[^/]+\/src\/client\//.test(path) || path.startsWith("packages/client/");
const pluginDirOf = (path: string): string | undefined => {
  const clientPkg = /^packages\/client\/[^/]+\/src\//.exec(path);
  if (clientPkg) return clientPkg[0];
  const dualPkg = /^(?:market|packages)\/[^/]+\/src\/client\//.exec(path);
  return dualPkg?.[0];
};
const SHELL_EXEMPT_PREFIXES = ["packages/client/ui-desk/", "packages/client/ui-widgets/", "packages/garden/", "market/health/"];
const workshopClient = (path: string): boolean =>
  path.startsWith("market/") && inClient(path) && !path.startsWith("market/health/") && !path.startsWith("market/health-desk/");
const inUi = (path: string): boolean => inClient(path) || path.startsWith("apps/web/src/");
const component = (path: string): boolean => inUi(path) && /\.(tsx|jsx|js)$/.test(path);
const shellPage = (path: string): boolean =>
  path.startsWith("apps/web/src/") ||
  (path.startsWith("packages/client/") && !path.startsWith("packages/client/ui-theme/") && !path.endsWith("/src/testing.ts"));
const renderer = (path: string): boolean => path.startsWith("packages/ui/");
const objectLayer = (path: string): boolean =>
  /^(market|packages)\/[^/]+\/src\//.test(path) && !inClient(path) && !renderer(path) && !path.startsWith("packages/client/");

function astOf(source: Source): AstNode | null {
  if (source.ast !== undefined) return source.ast;
  try {
    source.ast = parseModule(source.text, source.path);
  } catch {
    source.ast = null;
  }
  return source.ast;
}

function isDocumentTarget(node: unknown): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && inner.name === "document") return true;
  if (inner.type === "MemberExpression" && memberPropName(inner) === "document") {
    const obj = unwrapExpr(inner.object);
    return obj?.type === "Identifier" && (obj.name === "window" || obj.name === "globalThis");
  }
  return false;
}

function isGlobalRoot(node: unknown, names: ReadonlySet<string>): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && names.has(inner.name as string)) return true;
  if (inner.type === "MemberExpression") {
    const prop = memberPropName(inner);
    const obj = unwrapExpr(inner.object);
    return (
      prop !== undefined &&
      names.has(prop) &&
      obj?.type === "Identifier" &&
      (obj.name === "window" || obj.name === "globalThis" || obj.name === "self")
    );
  }
  return false;
}

function importsSourceMatching(ast: AstNode, match: (specifier: string) => boolean): boolean {
  let hit = false;
  walkAst(ast, (node) => {
    if (hit) return;
    if (
      (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
      node.source
    ) {
      const spec = staticStringValue(node.source);
      if (spec !== undefined && match(spec)) hit = true;
    } else if (node.type === "ImportExpression") {
      const spec = staticStringValue(node.source);
      if (spec !== undefined && match(spec)) hit = true;
    }
  });
  return hit;
}

function propKeyName(prop: AstNode): string | undefined {
  if (prop.type !== "Property") return undefined;
  const key = prop.key as AstNode | undefined;
  if (!prop.computed && key?.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

interface MainRegistration {
  readonly options: AstNode;
  readonly component?: AstNode | undefined;
}

function mainRegistrationsOf(ast: AstNode): MainRegistration[] {
  const out: MainRegistration[] = [];
  walkAst(ast, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    const isRegister =
      (callee?.type === "Identifier" && callee.name === "register") ||
      (callee?.type === "MemberExpression" && memberPropName(callee) === "register");
    if (!isRegister) return;
    const args = (node.arguments as unknown[] | undefined) ?? [];
    const first = unwrapExpr(args[0]);
    if (first?.type !== "ObjectExpression") return;
    const props = (first.properties as unknown[] | undefined) ?? [];
    for (const p of props) {
      const prop = p as AstNode | undefined;
      if (prop && propKeyName(prop) === "name" && staticStringValue(prop.value) === "main") {
        out.push({ options: first, component: unwrapExpr(args[1]) });
        break;
      }
    }
  });
  return out;
}

function resolveLocalPeer(fromPath: string, spec: string, byPath: ReadonlyMap<string, Source>): Source | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(fromPath), spec));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.jsx$/, ".tsx"),
  ];
  for (const cand of candidates) {
    const found = byPath.get(cand);
    if (found) return found;
  }
  return undefined;
}

function reachableLocalSubgraph(start: Source, dir: string, byPath: ReadonlyMap<string, Source>): Source[] {
  const seen = new Set<string>([start.path]);
  const queue: Source[] = [start];
  while (queue.length > 0) {
    const current = queue.shift() as Source;
    const ast = astOf(current);
    if (!ast) continue;
    walkAst(ast, (node) => {
      let spec: string | undefined;
      if (
        (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        node.source
      ) {
        spec = staticStringValue(node.source);
      } else if (node.type === "ImportExpression") {
        spec = staticStringValue(node.source);
      }
      if (!spec) return;
      const next = resolveLocalPeer(current.path, spec, byPath);
      if (next?.path.startsWith(dir) && !seen.has(next.path)) {
        seen.add(next.path);
        queue.push(next);
      }
    });
  }
  return [...seen].map((p) => byPath.get(p) as Source);
}

function hasBareV2PageWithoutShell(ast: AstNode): boolean {
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || (node.type !== "FunctionDeclaration" && node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression")) {
      return;
    }
    let hasV2PageClass = false;
    let hasShellOrBar = false;
    walkAst(node, (inner) => {
      if (inner.type === "JSXOpeningElement") {
        const name = inner.name as AstNode | undefined;
        if (name?.type === "JSXIdentifier" && name.name === "ShellPage") hasShellOrBar = true;
        const attrs = (inner.attributes as unknown[] | undefined) ?? [];
        for (const a of attrs) {
          const attr = a as AstNode | undefined;
          const attrName = attr?.name as AstNode | undefined;
          if (attr?.type === "JSXAttribute" && attrName?.type === "JSXIdentifier" && attrName.name === "className") {
            const cls = staticStringValue(attr.value);
            if (cls && /\bv2page\b/.test(cls)) hasV2PageClass = true;
          }
        }
      } else if (inner.type === "CallExpression") {
        const first = (inner.arguments as unknown[] | undefined)?.[0];
        if (staticStringValue(first) === "city.bar") hasShellOrBar = true;
      }
    });
    if (hasV2PageClass && !hasShellOrBar) hit = true;
  });
  return hit;
}

function hasStoreProperty(obj: AstNode): boolean {
  const props = (obj.properties as unknown[] | undefined) ?? [];
  for (const p of props) {
    const prop = p as AstNode | undefined;
    if (!prop || propKeyName(prop) !== "store") continue;
    const val = unwrapExpr(prop.value);
    if (val && !(val.type === "Identifier" && val.name === "undefined")) return true;
  }
  return false;
}

function callsSlotName(ast: AstNode, target: string): boolean {
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "CallExpression") return;
    const first = (node.arguments as unknown[] | undefined)?.[0];
    if (staticStringValue(first) === target) hit = true;
  });
  return hit;
}

function isNullLiteral(node: unknown): boolean {
  const inner = unwrapExpr(node);
  return inner?.type === "Literal" && inner.value === null;
}

function isSlotPropGuard(test: unknown): boolean {
  const inner = unwrapExpr(test);
  if (!inner) return false;
  if (inner.type === "Identifier" && inner.name === "renderFactorySlot") return true;
  if (inner.type === "MemberExpression" && memberPropName(inner) === "renderFactorySlot") return true;
  return false;
}

function conditionallyNullsSlot(ast: AstNode, target: string): boolean {
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "ConditionalExpression") return;
    if (isSlotPropGuard(node.test)) return;
    const cons = unwrapExpr(node.consequent);
    const alt = unwrapExpr(node.alternate);
    if (cons && isNullLiteral(alt) && callsSlotName(cons, target)) {
      hit = true;
      return;
    }
    if (alt && isNullLiteral(cons) && callsSlotName(alt, target)) hit = true;
  });
  return hit;
}

function hasNullSuspenseFallback(ast: AstNode): boolean {
  const imports = collectImportedBindings(ast);
  const suspenseNames = new Set<string>(["Suspense"]);
  const createElementNames = new Set<string>(["createElement"]);
  const reactNamespaces = new Set<string>(["React"]);
  for (const [local, info] of imports) {
    if (info.source === "react" && !info.typeOnly) {
      if (info.imported === "Suspense") suspenseNames.add(local);
      else if (info.imported === "createElement") createElementNames.add(local);
      else if (info.imported === "*" || info.imported === "default") reactNamespaces.add(local);
    }
  }
  const isSuspenseRef = (node: unknown): boolean => {
    const inner = unwrapExpr(node);
    if (!inner) return false;
    if (inner.type === "Identifier" && suspenseNames.has(inner.name as string)) return true;
    if (inner.type === "JSXIdentifier" && suspenseNames.has(inner.name as string)) return true;
    if (inner.type === "MemberExpression" && memberPropName(inner) === "Suspense") {
      const obj = unwrapExpr(inner.object);
      return obj?.type === "Identifier" && reactNamespaces.has(obj.name as string);
    }
    if (inner.type === "JSXMemberExpression") {
      const obj = inner.object as AstNode | undefined;
      const prop = inner.property as AstNode | undefined;
      return obj?.type === "JSXIdentifier" && reactNamespaces.has(obj.name as string) && prop?.name === "Suspense";
    }
    return false;
  };
  let hit = false;
  walkAst(ast, (node) => {
    if (hit) return;
    if (node.type === "JSXOpeningElement" && isSuspenseRef(node.name)) {
      const attrs = (node.attributes as unknown[] | undefined) ?? [];
      const fb = attrs.find((a) => {
        const attr = a as AstNode | undefined;
        const name = attr?.name as AstNode | undefined;
        return attr?.type === "JSXAttribute" && name?.type === "JSXIdentifier" && name.name === "fallback";
      }) as AstNode | undefined;
      if (!fb) {
        hit = true;
        return;
      }
      const val = fb.value as AstNode | undefined;
      if (!val || (val.type === "JSXExpressionContainer" && isNullLiteral(val.expression))) hit = true;
      return;
    }
    if (node.type === "CallExpression") {
      const callee = unwrapExpr(node.callee);
      const isCreate =
        (callee?.type === "Identifier" && createElementNames.has(callee.name as string)) ||
        (callee?.type === "MemberExpression" &&
          memberPropName(callee) === "createElement" &&
          unwrapExpr(callee.object)?.type === "Identifier" &&
          reactNamespaces.has((unwrapExpr(callee.object) as AstNode).name as string));
      if (!isCreate) return;
      const args = (node.arguments as unknown[] | undefined) ?? [];
      if (!isSuspenseRef(args[0])) return;
      const propsArg = unwrapExpr(args[1]);
      if (!propsArg || isNullLiteral(propsArg)) {
        hit = true;
        return;
      }
      if (propsArg.type === "ObjectExpression") {
        const props = (propsArg.properties as unknown[] | undefined) ?? [];
        const fbProp = props.find((p) => {
          const prop = p as AstNode | undefined;
          return prop !== undefined && propKeyName(prop) === "fallback";
        }) as AstNode | undefined;
        if (!fbProp || isNullLiteral(fbProp.value)) hit = true;
      }
    }
  });
  return hit;
}

function hasClientLazyOrSuspense(ast: AstNode): boolean {
  const imports = collectImportedBindings(ast);
  const reactNamespaces = new Set<string>(["React"]);
  for (const [local, info] of imports) {
    if (info.source !== "react" || info.typeOnly) continue;
    if (info.imported === "lazy" || info.imported === "Suspense") return true;
    if (info.imported === "*" || info.imported === "default") reactNamespaces.add(local);
  }
  let hit = false;
  walkAst(ast, (node) => {
    if (hit) return;
    if (node.type === "JSXOpeningElement") {
      const name = node.name as AstNode | undefined;
      if (name?.type === "JSXIdentifier" && name.name === "Suspense") {
        hit = true;
        return;
      }
      if (name?.type === "JSXMemberExpression") {
        const obj = name.object as AstNode | undefined;
        const prop = name.property as AstNode | undefined;
        if (obj?.type === "JSXIdentifier" && reactNamespaces.has(obj.name as string) && prop?.name === "Suspense") {
          hit = true;
          return;
        }
      }
    } else if (node.type === "MemberExpression") {
      const prop = memberPropName(node);
      if (prop === "lazy" || prop === "Suspense") {
        const obj = unwrapExpr(node.object);
        if (obj?.type === "Identifier" && reactNamespaces.has(obj.name as string)) hit = true;
      }
    }
  });
  return hit;
}

function walkOwnFunctionReturns(body: unknown, onReturn: (arg: unknown) => void): void {
  if (!body || typeof body !== "object") return;
  const root = body as AstNode;
  if (root.type !== "BlockStatement") {
    onReturn(root);
    return;
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const n = node as AstNode;
    if (typeof n.type !== "string") return;
    if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") return;
    if (n.type === "ReturnStatement") {
      onReturn(n.argument);
      return;
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === "type" || k === "loc" || k === "range" || k === "start" || k === "end" || k === "parent") continue;
      visit(v);
    }
  };
  visit(root.body);
}

function functionReturnsNull(ast: AstNode, targetName?: string): boolean {
  const body = (ast.body as unknown[] | undefined) ?? [];
  let hit = false;
  const matchesName = (name: unknown): boolean =>
    typeof name === "string" && (targetName !== undefined ? name === targetName : name.endsWith("Page"));
  const checkFn = (name: unknown, fnNode: AstNode | undefined): void => {
    if (hit || !matchesName(name) || !fnNode) return;
    walkOwnFunctionReturns(fnNode.body, (arg) => {
      if (isNullLiteral(arg)) hit = true;
    });
  };
  for (const raw of body) {
    if (hit) break;
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    const decl =
      stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
    if (!decl) continue;
    if (decl.type === "FunctionDeclaration") {
      const id = decl.id as AstNode | undefined;
      checkFn(id?.name, decl);
    } else if (decl.type === "VariableDeclaration") {
      const list = (decl.declarations as unknown[] | undefined) ?? [];
      for (const item of list) {
        const d = item as AstNode | undefined;
        const id = d?.id as AstNode | undefined;
        const init = unwrapExpr(d?.init);
        if (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") {
          checkFn(id?.name, init);
        }
      }
    }
  }
  return hit;
}

function usesWholePageSkeleton(ast: AstNode): boolean {
  const imports = collectImportedBindings(ast);
  const skelNames = new Set<string>(["PageSkeleton"]);
  for (const [local, info] of imports) {
    if (info.typeOnly) continue;
    if (info.imported === "PageSkeleton") {
      skelNames.add(local);
      return true;
    }
  }
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "JSXOpeningElement") return;
    const name = node.name as AstNode | undefined;
    if (name?.type === "JSXIdentifier" && skelNames.has(name.name as string)) hit = true;
  });
  return hit;
}

function hasDataHomeAttr(ast: AstNode): boolean {
  let hit = false;
  walkAst(ast, (node) => {
    if (hit) return;
    if (node.type === "JSXAttribute") {
      const name = node.name as AstNode | undefined;
      if (name?.type === "JSXIdentifier" && name.name === "data-home") hit = true;
    } else if (node.type === "Property" && propKeyName(node) === "data-home") {
      hit = true;
    }
  });
  return hit;
}

function callsDefineStore(ast: AstNode): boolean {
  const imports = collectImportedBindings(ast);
  const storeBindings = new Set<string>();
  const uiNamespaces = new Set<string>();
  for (const [local, info] of imports) {
    if (info.typeOnly || !(info.source === "@pol/ui" || info.source.startsWith("@pol/ui/"))) continue;
    if (info.imported === "defineStore") storeBindings.add(local);
    else if (info.imported === "*" || info.imported === "default") uiNamespaces.add(local);
  }
  if (storeBindings.size === 0 && uiNamespaces.size === 0) return false;
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type === "Identifier" && storeBindings.has(callee.name as string)) hit = true;
    else if (callee?.type === "MemberExpression" && memberPropName(callee) === "defineStore") {
      const obj = unwrapExpr(callee.object);
      if (obj?.type === "Identifier" && uiNamespaces.has(obj.name as string)) hit = true;
    }
  });
  return hit;
}

const DOM_QUERY_METHODS = new Set([
  "querySelector",
  "querySelectorAll",
  "getElementById",
  "getElementsByClassName",
  "getElementsByTagName",
  "getElementsByName",
]);

const BROWSER_GLOBALS = new Set(["localStorage", "sessionStorage", "indexedDB"]);

const RULES: readonly Rule[] = [
  {
    id: "dom-query",
    item: "6",
    says: "a component asks the page for a node (document.querySelector, getElementById); use a ref",
    fix: "bind a React ref (useRef<HTMLElement>(null)) to the JSX element instead of querying document",
    applies: component,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "MemberExpression") return;
        const prop = memberPropName(node);
        if (prop && (DOM_QUERY_METHODS.has(prop) || prop.startsWith("getElementsBy")) && isDocumentTarget(node.object)) {
          hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "inner-html",
    item: "6",
    says: "a component writes HTML as a string (innerHTML, outerHTML, insertAdjacentHTML)",
    fix: "render declarative JSX elements instead of writing innerHTML, outerHTML, or insertAdjacentHTML",
    applies: component,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (node.type === "AssignmentExpression") {
          const left = unwrapExpr(node.left);
          const prop = left ? memberPropName(left) : undefined;
          if (prop === "innerHTML" || prop === "outerHTML") hit = true;
        } else if (node.type === "CallExpression") {
          const callee = unwrapExpr(node.callee);
          if (callee && memberPropName(callee) === "insertAdjacentHTML") hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "dangerous-html",
    item: "6",
    says: "dangerouslySetInnerHTML outside a listed exception that says how the HTML is made safe",
    fix: "render structured JSX nodes instead of dangerouslySetInnerHTML",
    applies: inUi,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (node.type === "JSXAttribute") {
          const name = node.name as AstNode | undefined;
          if (name?.type === "JSXIdentifier" && name.name === "dangerouslySetInnerHTML") hit = true;
        } else if (node.type === "Property") {
          const key = node.key as AstNode | undefined;
          if (
            (!node.computed && key?.type === "Identifier" && key.name === "dangerouslySetInnerHTML") ||
            staticStringValue(key) === "dangerouslySetInnerHTML"
          ) {
            hit = true;
          }
        }
      });
      return hit;
    },
  },
  {
    id: "browser-in-component",
    item: "6",
    says: "a component calls the browser itself (fetch, localStorage, indexedDB, the camera); put it in the model or the plugin's apply",
    fix: "move IO (fetch, storage, indexedDB, media/network APIs) into the plugin's apply(ctx), projection model, or a ctx service",
    applies: component,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node, ancestors) => {
        if (hit) return;
        if (node.type === "CallExpression") {
          const callee = unwrapExpr(node.callee);
          if (isGlobalRoot(callee, new Set(["fetch", "getUserMedia"]))) {
            hit = true;
            return;
          }
          if (callee?.type === "MemberExpression" && memberPropName(callee) === "getUserMedia") {
            hit = true;
            return;
          }
        }
        if (node.type === "Identifier" && BROWSER_GLOBALS.has(node.name as string)) {
          const parent = ancestors.at(-1);
          const isPropName =
            (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) ||
            (parent?.type === "Property" && parent.key === node && !parent.computed) ||
            parent?.type === "JSXIdentifier";
          if (!isPropName) {
            hit = true;
            return;
          }
        }
        if (node.type === "MemberExpression") {
          if (isGlobalRoot(node, BROWSER_GLOBALS)) {
            hit = true;
            return;
          }
          if (memberPropName(node) === "connection" && isGlobalRoot(node.object, new Set(["navigator"]))) {
            hit = true;
          }
        }
      });
      return hit;
    },
  },
  {
    id: "imperative-dom",
    item: "6",
    says: "a view works the DOM itself (cloneNode, addEventListener): React draws it, and a node is reached by a ref",
    fix: "use declarative React JSX event props or manage external subscriptions in the plugin's apply(ctx)",
    applies: (path) => component(path),
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        if (!callee) return;
        if (callee.type === "Identifier" && callee.name === "addEventListener") {
          hit = true;
          return;
        }
        const prop = memberPropName(callee);
        if (prop === "cloneNode" || prop === "addEventListener") hit = true;
      });
      return hit;
    },
  },
  {
    id: "self-subscribe",
    item: "7",
    says: "a component subscribes itself in useEffect (subscribe, watch, onBatch); take a hook from its props",
    fix: "expose a Source<T> on ctx.provide('model.<name>', model) and pass the renderer's use<Name>(pick) hook via component props",
    applies: component,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      const imports = collectImportedBindings(ast);
      const effectNames = new Set<string>(["useEffect"]);
      const reactNamespaces = new Set<string>(["React"]);
      for (const [local, info] of imports) {
        if (info.source === "react" && !info.typeOnly) {
          if (info.imported === "useEffect") effectNames.add(local);
          if (info.imported === "*" || info.imported === "default") reactNamespaces.add(local);
        }
      }
      const isUseEffectCall = (node: AstNode): boolean => {
        if (node.type !== "CallExpression") return false;
        const callee = unwrapExpr(node.callee);
        if (!callee) return false;
        if (callee.type === "Identifier" && effectNames.has(callee.name as string)) return true;
        if (callee.type === "MemberExpression" && memberPropName(callee) === "useEffect") {
          const obj = unwrapExpr(callee.object);
          return obj?.type === "Identifier" && reactNamespaces.has(obj.name as string);
        }
        return false;
      };
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || !isUseEffectCall(node)) return;
        const args = (node.arguments as unknown[] | undefined) ?? [];
        const first = args[0] as AstNode | undefined;
        if (!first) return;
        walkAst(first, (inner) => {
          if (hit || inner.type !== "CallExpression") return;
          const callee = unwrapExpr(inner.callee);
          if (!callee) return;
          if (callee.type === "Identifier" && callee.name === "onBatch") {
            hit = true;
            return;
          }
          const prop = memberPropName(callee);
          if (prop === "subscribe" || prop === "watch" || prop === "onBatch") hit = true;
        });
      });
      return hit;
    },
  },
  {
    id: "sync-store",
    item: "7",
    says: "useSyncExternalStore outside @pol/ui: hooks are made from sources by the renderer",
    fix: "register a Source<T> on ctx.provide('model.<name>', model) and bind hooks through @pol/ui's ctx.slots.register",
    applies: (path) => !renderer(path),
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      const imports = collectImportedBindings(ast);
      for (const info of imports.values()) {
        if (info.imported === "useSyncExternalStore") return true;
      }
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (node.type === "Identifier" && node.name === "useSyncExternalStore") hit = true;
        else if (node.type === "MemberExpression" && memberPropName(node) === "useSyncExternalStore") hit = true;
      });
      return hit;
    },
  },
  {
    id: "old-tick",
    item: "7",
    says: "useTick or useFacts: V0.2's way to redraw on any change",
    fix: "subscribe to narrow derived sources via model selector hooks from ctx.provide('model.<name>', model)",
    applies: inUi,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      const imports = collectImportedBindings(ast);
      for (const info of imports.values()) {
        if (info.imported === "useTick" || info.imported === "useFacts") return true;
      }
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        if (callee?.type === "Identifier" && (callee.name === "useTick" || callee.name === "useFacts")) hit = true;
        else if (callee?.type === "MemberExpression") {
          const prop = memberPropName(callee);
          if (prop === "useTick" || prop === "useFacts") hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "js-in-client",
    item: "5",
    says: "a .js or .jsx file in an interface plugin; write .ts and .tsx",
    fix: "rename the file to .ts or .tsx and add explicit TypeScript prop/value types",
    applies: inClient,
    breaks: ({ path }) => /\.(js|jsx)$/.test(path),
  },
  {
    id: "dsh-import",
    item: "3",
    says: "dsh's packages imported outside @pol/ui",
    fix: "import slot and renderer helpers from @pol/ui instead of @deepseek-ai/dsh-client-*",
    applies: (path) => !renderer(path),
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      return importsSourceMatching(ast, (spec) => spec.startsWith("@deepseek-ai/dsh-client-"));
    },
  },
  {
    id: "react-in-object",
    item: "2",
    says: "an object layer imports React",
    fix: "keep model/object modules pure and place React imports under src/client/",
    applies: objectLayer,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      return importsSourceMatching(
        ast,
        (spec) => spec === "react" || spec === "react-dom" || spec.startsWith("react/") || spec.startsWith("react-dom/"),
      );
    },
  },
  {
    id: "web-page",
    item: "4",
    says: "apps/web is the carrier and holds the start only; pages and their parts go into packages",
    fix: "move page/UI modules out of apps/web/src/ into packages/client/* or market/*/src/client/",
    applies: (path) => path.startsWith("apps/web/src/") && /\.(ts|tsx|js|jsx)$/.test(path) && !/\.d\.ts$/.test(path),
    breaks: ({ path }) => path !== "apps/web/src/main.ts",
  },
  {
    id: "web-style",
    item: "27",
    says: "apps/web holds no page style: a package's styles are imported by its own interface, shared ones from @pol/ui-kit, @pol/ui-layout or @pol/ui-theme",
    fix: "import styles inside the owning package's src/client/ or @pol/ui-theme, @pol/ui-kit, @pol/ui-layout",
    styles: true,
    applies: (path) => path === "apps/web/index.html" || (path.startsWith("apps/web/src/") && path.endsWith(".css")),
    breaks: ({ path, text }) => path.endsWith(".css") || /<link\b[^>]*rel=["']?stylesheet/i.test(text),
  },
  {
    id: "hand-dom",
    item: "4",
    says: "a page made by hand with the DOM in the shell (createElement, replaceChildren): React draws it",
    fix: "render shell UI as React JSX components registered into ctx.slots",
    applies: shellPage,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        if (!callee) return;
        if (callee.type === "MemberExpression") {
          const prop = memberPropName(callee);
          if (prop === "replaceChildren") {
            hit = true;
            return;
          }
          if (prop === "createElement" && isDocumentTarget(callee.object)) {
            hit = true;
            return;
          }
        }
        if (callee.type === "Identifier" && callee.name === "h") {
          const first = (node.arguments as unknown[] | undefined)?.[0];
          if (staticStringValue(first) !== undefined || unwrapExpr(first)?.type === "TemplateLiteral") {
            hit = true;
          }
        }
      });
      return hit;
    },
  },
  {
    id: "root-entry",
    item: "16",
    says: "something registers into root: only the layout plugin (dsh's ui-layout) occupies it",
    fix: "register slots into 'main' or 'shell.overlay' instead of 'root'",
    applies: (path) => !path.startsWith("packages/client/ui-layout/"),
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        const isRegister =
          (callee?.type === "Identifier" && callee.name === "register") ||
          (callee?.type === "MemberExpression" && memberPropName(callee) === "register");
        if (!isRegister) return;
        const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
        if (first?.type !== "ObjectExpression") return;
        const props = (first.properties as unknown[] | undefined) ?? [];
        for (const p of props) {
          const prop = p as AstNode | undefined;
          if (prop?.type !== "Property") continue;
          const key = prop.key as AstNode | undefined;
          const isNameKey = (!prop.computed && key?.type === "Identifier" && key.name === "name") || staticStringValue(key) === "name";
          if (isNameKey && staticStringValue(prop.value) === "root") {
            hit = true;
            return;
          }
        }
      });
      return hit;
    },
  },
  {
    id: "sheet-html",
    item: "9",
    says: "os.sheet(html): a sheet made of HTML; use the parts library's Sheet",
    fix: "render sheets declaratively with the Sheet component from @pol/ui-kit",
    applies: () => true,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        if (callee?.type !== "MemberExpression" || memberPropName(callee) !== "sheet") return;
        const obj = unwrapExpr(callee.object);
        if (obj?.type === "Identifier" && obj.name === "os") {
          hit = true;
          return;
        }
        const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
        if (first?.type === "TemplateLiteral" || staticStringValue(first) !== undefined) hit = true;
      });
      return hit;
    },
  },
  {
    id: "view-os",
    item: "6",
    says: "a view given `os` (ViewOs): the shell's handle in a component's props",
    fix: "pass narrow model actions and selector hooks via props instead of ViewOs / osFor",
    applies: () => true,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (node.type === "Identifier" && node.name === "ViewOs") hit = true;
        else if (node.type === "CallExpression") {
          const callee = unwrapExpr(node.callee);
          if (callee?.type === "Identifier" && callee.name === "osFor") hit = true;
          else if (callee?.type === "MemberExpression" && memberPropName(callee) === "osFor") hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "render-view",
    item: "16",
    says: "renderView: a data tree drawn with the DOM; it is TreeView's (P5)",
    fix: "render data trees via @pol/ui-tree's TreeView component instead of renderView / redrawInto",
    applies: () => true,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        if (callee?.type === "Identifier" && (callee.name === "renderView" || callee.name === "redrawInto")) hit = true;
        else if (callee?.type === "MemberExpression") {
          const prop = memberPropName(callee);
          if (prop === "renderView" || prop === "redrawInto") hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "isolated-slots",
    item: "16",
    says: "ctx.isolate(\"slots\"): dsh's registry is the root's",
    fix: "register slots directly on root ctx.slots without calling isolate('slots')",
    applies: () => true,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit || node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        const isIsolate =
          (callee?.type === "Identifier" && callee.name === "isolate") ||
          (callee?.type === "MemberExpression" && memberPropName(callee) === "isolate");
        if (!isIsolate) return;
        const args = (node.arguments as unknown[] | undefined) ?? [];
        for (const arg of args) {
          if (staticStringValue(arg) === "slots") {
            hit = true;
            return;
          }
          const arr = unwrapExpr(arg);
          if (arr?.type === "ArrayExpression") {
            const elems = (arr.elements as unknown[] | undefined) ?? [];
            if (elems.some((e) => staticStringValue(e) === "slots")) {
              hit = true;
              return;
            }
          }
        }
      });
      return hit;
    },
  },
  {
    id: "ctx-ui",
    item: "16",
    says: "ctx.ui (UiService): retired; root standard hooks live on @pol/ui/renderer and pages live in ctx.slots",
    fix: "inject narrow services (ctx.slots, ctx.views, or ctx.layout) instead of ctx.ui",
    applies: () => true,
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (node.type === "MemberExpression" && memberPropName(node) === "ui") {
          const obj = unwrapExpr(node.object);
          if (obj?.type === "Identifier" && obj.name === "ctx") {
            hit = true;
            return;
          }
        }
        if (node.type === "CallExpression") {
          const callee = unwrapExpr(node.callee);
          const isGet =
            (callee?.type === "Identifier" && callee.name === "get") ||
            (callee?.type === "MemberExpression" && memberPropName(callee) === "get");
          if (isGet && staticStringValue((node.arguments as unknown[] | undefined)?.[0]) === "ui") hit = true;
        }
      });
      return hit;
    },
  },
  {
    id: "page-shell",
    item: "16",
    says: "a page registered in main omits or conditionally suppresses city.bar or city.line; render both shell status slots across routes",
    fix: "render renderFactorySlot('city.bar', ...) (passing goBack on sub-routes or flow: true on step wizards) and renderFactorySlot('city.line', {}) unconditionally in the page registered into 'main'",
    applies: (path) => pluginDirOf(path) !== undefined && !SHELL_EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix)),
    breaks: (source, all) => {
      const ast = astOf(source);
      const dir = pluginDirOf(source.path);
      if (!ast || !dir) return false;
      const regs = mainRegistrationsOf(ast);
      if (regs.length === 0) return false;
      const peers = all.filter((peer) => !peer.style && peer.path.startsWith(dir));
      const byPath = new Map(peers.map((peer) => [peer.path, peer]));
      for (const peer of peers) {
        const peerAst = astOf(peer);
        if (!peerAst) continue;
        if (conditionallyNullsSlot(peerAst, "city.bar") || conditionallyNullsSlot(peerAst, "city.line")) return true;
        if (!peer.path.startsWith("packages/client/ui-kit/") && hasBareV2PageWithoutShell(peerAst)) return true;
      }
      const imports = collectImportedBindings(ast);
      for (const reg of regs) {
        const compIdent = reg.component?.type === "Identifier" ? (reg.component.name as string) : undefined;
        const binding = compIdent ? imports.get(compIdent) : undefined;
        const entryTarget = binding ? resolveLocalPeer(source.path, binding.source, byPath) : undefined;
        const scope = entryTarget ? reachableLocalSubgraph(entryTarget, dir, byPath) : peers;
        let hasBar = false;
        let hasLine = false;
        for (const mod of scope) {
          const modAst = astOf(mod);
          if (!modAst) continue;
          if (!hasBar && callsSlotName(modAst, "city.bar")) hasBar = true;
          if (!hasLine && callsSlotName(modAst, "city.line")) hasLine = true;
        }
        if (!(hasBar && hasLine)) return true;
      }
      return false;
    },
  },
  {
    id: "no-suspense-null",
    item: "16",
    says: "a client Suspense boundary uses fallback={null}, causing blank flashes and missing shell navigation during chunk load",
    fix: "pass a shell-framed <PageSkeleton /> (from @pol/ui-kit/page-state) to Suspense fallback instead of null",
    applies: (path) => inClient(path) && !SHELL_EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix)),
    breaks: (source) => {
      const ast = astOf(source);
      return ast ? hasNullSuspenseFallback(ast) : false;
    },
  },
  {
    id: "no-client-lazy-suspense",
    item: "16",
    says: "a client module uses React.lazy or Suspense instead of synchronous dsh slot registration",
    fix: "register synchronous slot components via ctx.slots.register, or swap the slot registration after background import() resolves instead of React.lazy/Suspense",
    applies: (path) => inClient(path) && !path.startsWith("market/health/"),
    breaks: (source) => {
      const ast = astOf(source);
      return ast ? hasClientLazyOrSuspense(ast) : false;
    },
  },
  {
    id: "no-blank-page-gate",
    item: "16",
    says: "a first-party page returns null directly or replaces its outer shell chrome with whole-page PageSkeleton while loading",
    fix: "render city.bar, city.line, and outer navigation chrome on frame 1 and place <SectionSkeleton /> from @pol/ui-kit/page-state inside the unhydrated content pane",
    applies: (path) => inClient(path) && path.endsWith(".tsx") && !path.startsWith("market/health/"),
    breaks: (source, all) => {
      const ast = astOf(source);
      if (!ast) return false;
      if (source.path.endsWith("/page.tsx") && functionReturnsNull(ast)) return true;
      const dir = pluginDirOf(source.path);
      if (dir) {
        const peers = all.filter((peer) => !peer.style && peer.path.startsWith(dir));
        const byPath = new Map(peers.map((peer) => [peer.path, peer]));
        for (const peer of peers) {
          const peerAst = astOf(peer);
          if (!peerAst) continue;
          const imports = collectImportedBindings(peerAst);
          for (const reg of mainRegistrationsOf(peerAst)) {
            const compIdent = reg.component?.type === "Identifier" ? (reg.component.name as string) : undefined;
            if (!compIdent) continue;
            if (peer.path === source.path && functionReturnsNull(ast, compIdent)) return true;
            const binding = imports.get(compIdent);
            const target = binding ? resolveLocalPeer(peer.path, binding.source, byPath) : undefined;
            if (target?.path === source.path && functionReturnsNull(ast, binding?.imported ?? compIdent)) return true;
          }
        }
      }
      if (
        workshopClient(source.path) ||
        source.path.startsWith("packages/garden/src/client/") ||
        source.path.startsWith("packages/app-hall/src/client/") ||
        source.path.startsWith("packages/app-vault/src/client/")
      ) {
        return usesWholePageSkeleton(ast);
      }
      return false;
    },
  },
  {
    id: "no-data-home",
    item: "20",
    says: "a client component renders a legacy V0.2 [data-home] button instead of city.bar",
    fix: "render renderFactorySlot('city.bar', ...) (with goBack on sub-routes or flow: true on step wizards) instead of [data-home] buttons",
    applies: (path) => inClient(path) && !SHELL_EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix)),
    breaks: (source) => {
      const ast = astOf(source);
      return ast ? hasDataHomeAttr(ast) : false;
    },
  },
  {
    id: "workshop-store",
    item: "8",
    says: "a workshop page registered in main omits a per-registration defineStore store",
    fix: "create a store factory with defineStore from @pol/ui and pass store into ctx.slots.register({ name: 'main', store, ... })",
    applies: workshopClient,
    breaks: (source, all) => {
      const ast = astOf(source);
      const dir = pluginDirOf(source.path);
      if (!ast || !dir) return false;
      const regs = mainRegistrationsOf(ast);
      if (regs.length === 0) return false;
      if (regs.some((reg) => !hasStoreProperty(reg.options))) return true;
      for (const peer of all) {
        if (peer.style || !peer.path.startsWith(dir)) continue;
        const peerAst = astOf(peer);
        if (peerAst && callsDefineStore(peerAst)) return false;
      }
      return true;
    },
  },
  {
    id: "bare-han",
    item: "10",
    says: "a component renders bare Chinese JSX text or attribute instead of going through locale t(...)",
    fix: "wrap user-facing text in English t(...) from the slot's locale and add its Simplified Chinese entry to packages/locale/src/locale/l10n/hans/<domain>.json",
    applies: (path) => inUi(path) && path.endsWith(".tsx"),
    breaks: (source) => {
      const ast = astOf(source);
      return ast ? hasBareHanInComponent(ast) : false;
    },
  },
  {
    id: "auth-guard-awaits-boot",
    item: "14",
    says: "a workshop page renders a page-level sign-in or coordinator denial without awaiting boot key/city readiness",
    fix: "gate page-level sign-in and office denials on useMe((m) => m.loading === true) or useCity((c) => c.loaded) so fast-boot key unlock never flashes a false denial",
    applies: (path) => workshopClient(path) && path.endsWith("/page.tsx"),
    breaks: (source) => {
      const ast = astOf(source);
      if (!ast) return false;
      let hasDenial = false;
      let awaitsBoot = false;
      walkAst(ast, (node) => {
        if (node.type !== "CallExpression") return;
        const callee = unwrapExpr(node.callee);
        const name =
          callee?.type === "Identifier"
            ? (callee.name as string)
            : callee?.type === "MemberExpression"
              ? memberPropName(callee)
              : undefined;
        const first = (node.arguments as unknown[] | undefined)?.[0];
        if (name === "t") {
          const text = staticStringValue(first);
          if (text && /^(Sign in to |Only coordinators\b)/.test(text)) hasDenial = true;
        } else if (name === "useMe" || name === "useCity") {
          const targetProp = name === "useMe" ? "loading" : "loaded";
          const fn = unwrapExpr(first);
          if (fn) {
            walkAst(fn, (inner) => {
              if (inner.type === "MemberExpression" && memberPropName(inner) === targetProp) awaitsBoot = true;
            });
          }
        }
      });
      return hasDenial && !awaitsBoot;
    },
  },
];

const SKIP = new Set(["node_modules", "dist", "test", "l10n", "vendor"]);
const FORBIDDEN_CLIENT_SERVICES: ReadonlySet<string> = new Set(["store", "files", "keys", "data", "pod", "garden"]);
const FORBIDDEN_CLIENT_IMPORT_PKGS: ReadonlySet<string> = new Set(["@pol/device", "@pol/pod", "@pol/garden"]);
const UI_TS_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSInstantiationExpression",
]);

function isForbiddenClientService(name: string): boolean {
  return FORBIDDEN_CLIENT_SERVICES.has(name) || name.startsWith("svc.");
}

function commandPkgOf(path: string): string | undefined {
  return /^(market\/[^/]+|packages\/(?:app-[^/]+|[^/]+))\/src\//.exec(path)?.[1];
}

function isInUiTypePosition(node: AstNode, ancestors: readonly AstNode[]): boolean {
  for (const anc of ancestors) {
    if (anc.type === "ImportDeclaration" && anc.importKind === "type") return true;
    if (anc.type === "ImportSpecifier" && anc.importKind === "type") return true;
    if (!anc.type.startsWith("TS")) continue;
    if (!UI_TS_WRAPPERS.has(anc.type)) return true;
    const ann = anc.typeAnnotation as AstNode | undefined;
    const targs = anc.typeArguments as AstNode | undefined;
    if (ann && node.start >= ann.start && node.end <= ann.end) return true;
    if (targs && node.start >= targs.start && node.end <= targs.end) return true;
  }
  return false;
}

function isContextTypeAnnotation(annWrapper: unknown): boolean {
  const wrapper = annWrapper as AstNode | undefined;
  const ann = wrapper?.type === "TSTypeAnnotation" ? (wrapper.typeAnnotation as AstNode | undefined) : wrapper;
  if (ann?.type !== "TSTypeReference") return false;
  const typeName = ann.typeName as AstNode | undefined;
  if (typeName?.type === "Identifier") return typeName.name === "Context" || typeName.name === "AppContext";
  if (typeName?.type === "TSQualifiedName") {
    const right = typeName.right as AstNode | undefined;
    return right?.type === "Identifier" && (right.name === "Context" || right.name === "AppContext");
  }
  return false;
}

export interface ClientServiceHit {
  readonly target: string;
  readonly line: number;
  readonly col: number;
}

export function findClientServiceCalls(source: Source): ClientServiceHit[] {
  const ast = astOf(source);
  if (!ast) return [];
  const hits: ClientServiceHit[] = [];
  const seen = new Set<string>();
  const recordHit = (target: string, offset: number): void => {
    const { line, col } = lineColOf(source.text, offset);
    const key = `${line}:${col}:${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ target, line, col });
  };

  const scanServiceList = (arr: AstNode): void => {
    for (const raw of (arr.elements as unknown[] | undefined) ?? []) {
      const el = unwrapExpr(raw);
      if (!el) continue;
      const val = staticStringValue(el);
      if (val && isForbiddenClientService(val)) recordHit(val, el.start);
    }
  };

  const scanInjectExpr = (expr: AstNode | undefined): void => {
    if (!expr) return;
    if (expr.type === "ArrayExpression") {
      scanServiceList(expr);
      return;
    }
    if (expr.type === "ObjectExpression") {
      for (const raw of (expr.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (prop?.type !== "Property") continue;
        const keyName = propKeyName(prop);
        if (keyName === "required" || keyName === "optional") {
          const val = unwrapExpr(prop.value);
          if (val?.type === "ArrayExpression") scanServiceList(val);
        } else if (keyName && isForbiddenClientService(keyName)) {
          recordHit(keyName, (prop.key as AstNode | undefined)?.start ?? prop.start);
        }
      }
    }
  };

  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ImportDeclaration" && stmt.importKind !== "type") {
      const spec = staticStringValue(stmt.source);
      if (!spec) continue;
      const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
      const hasValueImport =
        specs.length === 0 ||
        specs.some((s) => {
          const sp = s as AstNode | undefined;
          return sp?.importKind !== "type";
        });
      if (hasValueImport && [...FORBIDDEN_CLIENT_IMPORT_PKGS].some((pkg) => spec === pkg || spec.startsWith(`${pkg}/`))) {
        recordHit(spec, stmt.start);
      }
    }
    const decl = stmt.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
    if (decl?.type === "VariableDeclaration") {
      for (const d of (decl.declarations as unknown[] | undefined) ?? []) {
        const declarator = d as AstNode | undefined;
        const id = declarator?.id as AstNode | undefined;
        if (id?.type === "Identifier" && id.name === "inject") {
          scanInjectExpr(unwrapExpr(declarator?.init));
        }
      }
    }
  }

  const ctxBindings = new Set<string>(["ctx"]);
  const nonCtxShadowed = new Set<string>();

  const checkDestructuredCtx = (pattern: AstNode | undefined): void => {
    if (pattern?.type !== "ObjectPattern") return;
    for (const raw of (pattern.properties as unknown[] | undefined) ?? []) {
      const prop = raw as AstNode | undefined;
      if (prop?.type !== "Property") continue;
      const keyName = propKeyName(prop);
      if (keyName && isForbiddenClientService(keyName)) {
        recordHit(keyName, (prop.key as AstNode | undefined)?.start ?? prop.start);
      }
    }
  };

  walkAst(ast, (node) => {
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
      const fnId = (node.id as AstNode | undefined)?.name;
      const params = (node.params as unknown[] | undefined) ?? [];
      for (let i = 0; i < params.length; i++) {
        const param = params[i] as AstNode | undefined;
        if (!param) continue;
        const isApplyCtx = i === 0 && fnId === "apply";
        const isTypedCtx = isContextTypeAnnotation(param.typeAnnotation);
        if (isApplyCtx || isTypedCtx) {
          if (param.type === "Identifier" && typeof param.name === "string") ctxBindings.add(param.name);
          else if (param.type === "ObjectPattern") checkDestructuredCtx(param);
        }
      }
    } else if (node.type === "ExportDefaultDeclaration") {
      const decl = unwrapExpr(node.declaration);
      if (decl?.type === "FunctionDeclaration" || decl?.type === "FunctionExpression" || decl?.type === "ArrowFunctionExpression") {
        const first = (decl.params as AstNode[] | undefined)?.[0];
        if (first?.type === "Identifier" && typeof first.name === "string") ctxBindings.add(first.name);
        else if (first?.type === "ObjectPattern") checkDestructuredCtx(first);
      }
    } else if (node.type === "Property" || node.type === "MethodDefinition") {
      const key = node.key as AstNode | undefined;
      const keyName = !node.computed && key?.type === "Identifier" ? key.name : staticStringValue(key);
      if (keyName === "inject" && node.type === "Property") {
        scanInjectExpr(unwrapExpr(node.value));
      }
      if (keyName === "apply") {
        const fn = unwrapExpr(node.value);
        const first = (fn?.params as AstNode[] | undefined)?.[0];
        if (first?.type === "Identifier" && typeof first.name === "string") ctxBindings.add(first.name);
        else if (first?.type === "ObjectPattern") checkDestructuredCtx(first);
      }
    } else if (node.type === "CallExpression") {
      const callee = unwrapExpr(node.callee);
      if (callee?.type === "MemberExpression" && memberPropName(callee) === "inject") {
        const args = (node.arguments as unknown[] | undefined) ?? [];
        const first = unwrapExpr(args[0]);
        if (first?.type === "ArrayExpression") scanServiceList(first);
        else {
          const single = staticStringValue(first);
          if (single && isForbiddenClientService(single) && first) recordHit(single, first.start);
        }
        const cb = unwrapExpr(args[1]);
        if (cb?.type === "ArrowFunctionExpression" || cb?.type === "FunctionExpression") {
          const subParam = (cb.params as AstNode[] | undefined)?.[0];
          if (subParam?.type === "Identifier" && typeof subParam.name === "string") ctxBindings.add(subParam.name);
          else if (subParam?.type === "ObjectPattern") checkDestructuredCtx(subParam);
        }
      }
    } else if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      const init = unwrapExpr(node.init);
      if (id?.type === "Identifier" && typeof id.name === "string") {
        if (id.name === "apply" && (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")) {
          const first = (init.params as AstNode[] | undefined)?.[0];
          if (first?.type === "Identifier" && typeof first.name === "string") ctxBindings.add(first.name);
          else if (first?.type === "ObjectPattern") checkDestructuredCtx(first);
        }
        if (init?.type === "Identifier" && ctxBindings.has(init.name as string)) {
          ctxBindings.add(id.name);
        } else if (id.name === "ctx" && init) {
          nonCtxShadowed.add("ctx");
        }
      }
    }
  });

  const isCtxRef = (node: unknown): boolean => {
    const inner = unwrapExpr(node);
    if (!inner) return false;
    if (inner.type === "Identifier" && typeof inner.name === "string") {
      if (inner.name === "ctx" && nonCtxShadowed.has("ctx") && ctxBindings.size === 1) return false;
      return ctxBindings.has(inner.name);
    }
    if (inner.type === "MemberExpression" && memberPropName(inner) === "ctx" && unwrapExpr(inner.object)?.type === "ThisExpression") {
      return true;
    }
    return false;
  };

  walkAst(ast, (node, ancestors) => {
    if (isInUiTypePosition(node, ancestors)) return;
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      if (id?.type === "ObjectPattern" && isCtxRef(node.init)) {
        checkDestructuredCtx(id);
      }
      return;
    }
    if (node.type === "MemberExpression" && isCtxRef(node.object)) {
      const prop = memberPropName(node);
      if (prop && isForbiddenClientService(prop)) {
        recordHit(prop, node.start);
      }
      return;
    }
    if (node.type === "CallExpression") {
      const callee = unwrapExpr(node.callee);
      if (callee?.type === "MemberExpression" && memberPropName(callee) === "get" && isCtxRef(callee.object)) {
        const arg0 = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
        const svcName = staticStringValue(arg0);
        if (svcName && isForbiddenClientService(svcName)) {
          recordHit(svcName, arg0?.start ?? node.start);
        }
      }
    }
  });

  return hits;
}

export interface SlotOwnerCallbackHit {
  readonly path: string;
  readonly prop: string;
  readonly line: number;
  readonly col: number;
}

function tsMemberKeyName(member: AstNode): string | undefined {
  const key = member.key as AstNode | undefined;
  if (!key) return undefined;
  if (!member.computed && key.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

function unwrapTypeAnn(node: unknown): AstNode | undefined {
  let cur = node as AstNode | undefined;
  while (cur) {
    if (cur.type === "TSTypeAnnotation" || cur.type === "TSParenthesizedType") {
      cur = cur.typeAnnotation as AstNode | undefined;
      continue;
    }
    return cur;
  }
  return undefined;
}

export function findSlotOwnerCallbacks(pkgSources: readonly Source[]): SlotOwnerCallbackHit[] {
  const typeMap = new Map<string, { readonly source: Source; readonly node: AstNode }[]>();
  const roots: { readonly source: Source; readonly typeNode: AstNode }[] = [];

  for (const source of pkgSources) {
    if (source.style) continue;
    const ast = astOf(source);
    if (!ast) continue;
    walkAst(ast, (node) => {
      if (node.type === "TSInterfaceDeclaration" || node.type === "TSTypeAliasDeclaration") {
        const id = node.id as AstNode | undefined;
        const name = id?.type === "Identifier" && typeof id.name === "string" ? id.name : undefined;
        if (!name) return;
        typeMap.set(name, [...(typeMap.get(name) ?? []), { source, node }]);

        if (node.type === "TSInterfaceDeclaration" && name === "SlotMap") {
          const body = (node.body as AstNode | undefined)?.body as AstNode[] | undefined;
          for (const member of body ?? []) {
            if (member.type !== "TSPropertySignature") continue;
            const slotSpec = unwrapTypeAnn(member.typeAnnotation);
            if (slotSpec?.type !== "TSTypeLiteral") continue;
            for (const sub of (slotSpec.members as AstNode[] | undefined) ?? []) {
              if (sub.type === "TSPropertySignature" && tsMemberKeyName(sub) === "owner") {
                const ownerType = unwrapTypeAnn(sub.typeAnnotation);
                if (ownerType) roots.push({ source, typeNode: ownerType });
              }
            }
          }
        } else if (name.endsWith("Places")) {
          const members: AstNode[] =
            node.type === "TSInterfaceDeclaration"
              ? (((node.body as AstNode | undefined)?.body as AstNode[] | undefined) ?? [])
              : unwrapTypeAnn(node.typeAnnotation)?.type === "TSTypeLiteral"
                ? ((unwrapTypeAnn(node.typeAnnotation)?.members as AstNode[] | undefined) ?? [])
                : [];
          for (const member of members) {
            if (member.type !== "TSPropertySignature") continue;
            const propName = tsMemberKeyName(member);
            if (!propName?.includes(".")) continue;
            const propType = unwrapTypeAnn(member.typeAnnotation);
            if (!propType) continue;
            if (propType.type === "TSTypeLiteral") {
              const innerMembers = (propType.members as AstNode[] | undefined) ?? [];
              const ownerSub = innerMembers.find((m) => m.type === "TSPropertySignature" && tsMemberKeyName(m) === "owner");
              const hasKind = innerMembers.some((m) => m.type === "TSPropertySignature" && tsMemberKeyName(m) === "kind");
              if (hasKind && ownerSub) {
                const ownerType = unwrapTypeAnn(ownerSub.typeAnnotation);
                if (ownerType) roots.push({ source, typeNode: ownerType });
                continue;
              }
            }
            roots.push({ source, typeNode: propType });
          }
        }
      }
    });
  }

  const hits: SlotOwnerCallbackHit[] = [];
  const recorded = new Set<string>();
  const addHit = (source: Source, prop: string, offset: number): void => {
    const { line, col } = lineColOf(source.text, offset);
    const key = `${source.path}:${line}:${col}:${prop}`;
    if (recorded.has(key)) return;
    recorded.add(key);
    hits.push({ path: source.path, prop, line, col });
  };

  const containsFnType = (raw: unknown, seenAliases: Set<string>): boolean => {
    const t = unwrapTypeAnn(raw);
    if (!t) return false;
    if (t.type === "TSFunctionType" || t.type === "TSConstructorType") return true;
    if (t.type === "TSUnionType" || t.type === "TSIntersectionType") {
      return ((t.types as unknown[] | undefined) ?? []).some((item) => containsFnType(item, seenAliases));
    }
    if (t.type === "TSTypeReference") {
      const typeName = t.typeName as AstNode | undefined;
      const name = typeName?.type === "Identifier" && typeof typeName.name === "string" ? typeName.name : undefined;
      if (name === "Function") return true;
      if (name && !seenAliases.has(name)) {
        seenAliases.add(name);
        for (const decl of typeMap.get(name) ?? []) {
          if (decl.node.type === "TSTypeAliasDeclaration" && containsFnType(decl.node.typeAnnotation, seenAliases)) {
            return true;
          }
          if (decl.node.type === "TSInterfaceDeclaration") {
            const body = ((decl.node.body as AstNode | undefined)?.body as AstNode[] | undefined) ?? [];
            if (body.some((m) => m.type === "TSCallSignatureDeclaration")) return true;
          }
        }
      }
    }
    return false;
  };

  const inspectMembers = (source: Source, members: readonly AstNode[]): void => {
    for (const m of members) {
      if (m.type === "TSMethodSignature") {
        addHit(source, tsMemberKeyName(m) ?? "<method>", m.start);
      } else if (m.type === "TSCallSignatureDeclaration") {
        addHit(source, "<call>", m.start);
      } else if (m.type === "TSPropertySignature" && containsFnType(m.typeAnnotation, new Set())) {
        addHit(source, tsMemberKeyName(m) ?? "<callback>", m.start);
      }
    }
  };

  const visitOwnerType = (source: Source, raw: unknown, visited: Set<string>): void => {
    const t = unwrapTypeAnn(raw);
    if (!t) return;
    if (t.type === "TSTypeLiteral") {
      inspectMembers(source, (t.members as AstNode[] | undefined) ?? []);
      return;
    }
    if (t.type === "TSIntersectionType" || t.type === "TSUnionType") {
      for (const sub of (t.types as unknown[] | undefined) ?? []) visitOwnerType(source, sub, visited);
      return;
    }
    if (t.type === "TSTypeReference") {
      const targs = ((t.typeArguments as AstNode | undefined)?.params as unknown[] | undefined) ?? [];
      for (const arg of targs) visitOwnerType(source, arg, visited);
      const typeName = t.typeName as AstNode | undefined;
      const name = typeName?.type === "Identifier" && typeof typeName.name === "string" ? typeName.name : undefined;
      if (!name) return;
      for (const decl of typeMap.get(name) ?? []) {
        const key = `${decl.source.path}:${decl.node.start}:${name}`;
        if (visited.has(key)) continue;
        visited.add(key);
        if (decl.node.type === "TSInterfaceDeclaration") {
          inspectMembers(decl.source, ((decl.node.body as AstNode | undefined)?.body as AstNode[] | undefined) ?? []);
          for (const ext of (decl.node.extends as AstNode[] | undefined) ?? []) {
            const expr = ext.expression as AstNode | undefined;
            if (expr?.type === "Identifier" && typeof expr.name === "string") {
              visitOwnerType(decl.source, { type: "TSTypeReference", typeName: expr, start: ext.start, end: ext.end }, visited);
            }
          }
        } else if (decl.node.type === "TSTypeAliasDeclaration") {
          visitOwnerType(decl.source, decl.node.typeAnnotation, visited);
        }
      }
      return;
    }
    if (t.type === "TSIndexedAccessType") {
      const objType = unwrapTypeAnn(t.objectType);
      const idxType = unwrapTypeAnn(t.indexType);
      const objName =
        objType?.type === "TSTypeReference" && (objType.typeName as AstNode | undefined)?.type === "Identifier"
          ? ((objType.typeName as AstNode).name as string)
          : undefined;
      const idxKey = idxType?.type === "TSLiteralType" ? staticStringValue(idxType.literal) : undefined;
      if (!objName) return;
      for (const decl of typeMap.get(objName) ?? []) {
        const members: AstNode[] =
          decl.node.type === "TSInterfaceDeclaration"
            ? (((decl.node.body as AstNode | undefined)?.body as AstNode[] | undefined) ?? [])
            : unwrapTypeAnn(decl.node.typeAnnotation)?.type === "TSTypeLiteral"
              ? ((unwrapTypeAnn(decl.node.typeAnnotation)?.members as AstNode[] | undefined) ?? [])
              : [];
        for (const member of members) {
          if (member.type !== "TSPropertySignature") continue;
          if (idxKey !== undefined && tsMemberKeyName(member) !== idxKey) continue;
          visitOwnerType(decl.source, member.typeAnnotation, visited);
        }
      }
    }
  };

  for (const root of roots) {
    visitOwnerType(root.source, root.typeNode, new Set());
  }

  return hits;
}

function sources(root: string, dir: string, out: Source[] = []): Source[] {
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP.has(name)) continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) sources(root, path, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(name) && !name.endsWith(".d.ts")) out.push({ path, text: readFileSync(join(root, path), "utf8") });
  }
  return out;
}

function styleSources(root: string): Source[] {
  const out: Source[] = [];
  const page = join(root, "apps/web/index.html");
  if (statSync(page, { throwIfNoEntry: false })?.isFile())
    out.push({ path: "apps/web/index.html", text: readFileSync(page, "utf8"), style: true });
  const src = join(root, "apps/web/src");
  if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(src))
    if (name.endsWith(".css")) out.push({ path: `apps/web/src/${name}`, text: readFileSync(join(src, name), "utf8"), style: true });
  return out;
}

function packagesIn(root: string, group: string): string[] {
  if (!statSync(join(root, group), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(join(root, group))
    .filter((name) => statSync(join(root, group, name, "src"), { throwIfNoEntry: false })?.isDirectory())
    .map((name) => `${group}/${name}/src`);
}

export function listAt(root: string, ref: string): Exempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    );
  } catch {
    return undefined;
  }
}

const covers = (entry: Exempt, path: string, rule: string): boolean =>
  entry.rule === rule && (entry.file.endsWith("/") ? path.startsWith(entry.file) : path === entry.file);

export function check(root: string, before: readonly Exempt[] | undefined, beforeCss?: readonly CssExempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as Exempt[];
  const files = ["apps", "packages", "packages/client", "market"]
    .flatMap((group) => packagesIn(root, group))
    .flatMap((dir) => sources(root, dir))
    .concat(styleSources(root));
  const used = new Set<Exempt>();
  for (const source of files) {
    for (const rule of RULES) {
      if (rule.styles !== source.style || !rule.applies(source.path) || !rule.breaks(source, files)) continue;
      const entry = exempt.find((e) => e.rule === rule.id && e.file === source.path) ?? exempt.find((e) => covers(e, source.path, rule.id));
      if (entry) used.add(entry);
      else problems.push(`${source.path}: ${rule.id} (standard ${rule.item}): ${rule.says} — Fix: ${rule.fix}`);
    }
  }

  const CLI_FIRST_EXEMPT_PKGS = new Set(["market/health", "market/health-desk"]);
  const commandPkgs = new Set<string>();
  for (const source of files) {
    if (source.style) continue;
    const pkg = commandPkgOf(source.path);
    if (!pkg || CLI_FIRST_EXEMPT_PKGS.has(pkg)) continue;
    if (
      source.path === `${pkg}/src/commands.ts` ||
      pkg.startsWith("market/") ||
      (pkg.startsWith("packages/app-") && pkg !== "packages/app-kit") ||
      pkg === "packages/upgrade"
    ) {
      commandPkgs.add(pkg);
    }
  }

  for (const pkg of [...commandPkgs].sort()) {
    const pkgSources = files.filter((f) => !f.style && f.path.startsWith(`${pkg}/src/`));
    for (const source of pkgSources) {
      if (source.path === `${pkg}/src/client/face.ts` || source.path === `${pkg}/src/client/face.tsx`) {
        problems.push(
          `[no-client-thick-module] ${source.path}:1:1 — thick client module '${source.path}' is forbidden in packages with src/commands.ts\n  Fix: delete ${source.path}, move business logic into ${pkg}/src/commands.ts, and bind commands in ${pkg}/src/client/index.ts via bindCommands(model.commands, '<domain>')`,
        );
      }
      if (source.path.startsWith(`${pkg}/src/client/`)) {
        for (const hit of findClientServiceCalls(source)) {
          problems.push(
            `[no-client-service-call] ${source.path}:${hit.line}:${hit.col} — client UI accesses kernel/host service '${hit.target}' directly instead of going through model.commands\n  Fix: move '${hit.target}' reads/writes into ${pkg}/src/commands.ts (defineCommands) and call them from src/client/ via bindCommands(model.commands, '<domain>')`,
          );
        }
      }
    }
    for (const hit of findSlotOwnerCallbacks(pkgSources)) {
      problems.push(
        `[no-slot-owner-callback] ${hit.path}:${hit.line}:${hit.col} — slot owner type declares callback/method '${hit.prop}' instead of plain serializable data\n  Fix: pass only plain serializable IDs/fields in SlotMap/*Places owner props and expose cross-plugin actions via ctx.provide('domain.<name>', ...) or ${pkg}/src/commands.ts`,
      );
    }
  }
  for (const entry of exempt) {
    if (!RULES.some((r) => r.id === entry.rule)) problems.push(`${EXEMPT_FILE}: ${entry.file} names no rule called ${entry.rule}`);
    else if (!used.has(entry)) problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) breaks it no more: take the entry out`);
    if (entry.why.trim() === "") problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) says no why`);
  }
  if (before) {
    for (const entry of exempt) {
      const places = [entry.file, ...(entry.was === undefined ? [] : typeof entry.was === "string" ? [entry.was] : entry.was)];
      if (!before.some((b) => b.rule === entry.rule && places.includes(b.file))) {
        problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) is not in origin/main's list; the list only shrinks`);
      }
    }
    if (exempt.length > before.length) {
      problems.push(`${EXEMPT_FILE}: ${exempt.length} entries, origin/main's has ${before.length}; the list only shrinks`);
    }
  }
  problems.push(...auditCssTokens(root, beforeCss));
  problems.push(...auditEnglishPack(root));
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  if (process.argv.includes("--baseline-css")) {
    const list = scanCssBaseline(root);
    writeFileSync(join(root, CSS_EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const total = list.reduce((sum, e) => sum + e.max, 0);
    console.log(`wrote ${CSS_EXEMPT_FILE}: ${total} legacy CSS token violations ratcheted across ${list.length} entries`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"), listCssAt(root, "origin/main"));
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  the front end's standard holds where it is checked (${EXEMPT_FILE} lists what came before it)`);
}
