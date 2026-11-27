import { parseAst } from "vite";

/** Generic ESTree node produced by Vite's OXC parser with byte offsets. */
export interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

/** 1-based line and column location in source text. */
export interface LineCol {
  readonly line: number;
  readonly col: number;
}

/** Imported binding tracked to its module source and original export name. */
export interface ImportedBinding {
  readonly source: string;
  readonly imported: string;
  readonly typeOnly: boolean;
}

function langForPath(path?: string): "ts" | "tsx" | "js" | "jsx" {
  if (!path) return "tsx";
  if (path.endsWith(".tsx")) return "tsx";
  if (path.endsWith(".jsx")) return "jsx";
  if (path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".cjs")) return "js";
  return "ts";
}

/** Parse TypeScript/TSX/JS source text into an ESTree Program node. */
export function parseModule(text: string, path?: string): AstNode {
  const clean = text.startsWith("#!") ? `//${text.slice(2)}` : text;
  const lang = langForPath(path);
  try {
    const program: object = parseAst(clean, { lang });
    return program as AstNode;
  } catch {
    if (lang !== "tsx") {
      const program: object = parseAst(clean, { lang: "tsx" });
      return program as AstNode;
    }
    throw new Error(`Failed to parse AST${path ? ` for ${path}` : ""}`);
  }
}

/** Convert a 0-based character offset to 1-based line and column numbers. */
export function lineColOf(text: string, offset: number): LineCol {
  let line = 1;
  let lineStart = 0;
  const limit = Math.min(Math.max(0, offset), text.length);
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, col: limit - lineStart + 1 };
}

function isAstNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/** Walk every node in an ESTree subtree, passing the node and its ancestor stack. */
export function walkAst(root: AstNode, visit: (node: AstNode, ancestors: readonly AstNode[]) => void): void {
  const stack: AstNode[] = [];
  const traverse = (node: AstNode): void => {
    visit(node, stack);
    stack.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "start" || key === "end" || value === null || value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isAstNode(item)) traverse(item);
        }
      } else if (isAstNode(value)) {
        traverse(value);
      }
    }
    stack.pop();
  };
  traverse(root);
}

/** Strip transparent expression wrappers (chains, parens, TS type assertions). */
export function unwrapExpr(node: unknown): AstNode | undefined {
  let cur = isAstNode(node) ? node : undefined;
  while (cur) {
    if (
      cur.type === "ChainExpression" ||
      cur.type === "ParenthesizedExpression" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "TSAsExpression" ||
      cur.type === "TSTypeAssertion" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSInstantiationExpression"
    ) {
      cur = isAstNode(cur.expression) ? cur.expression : undefined;
      continue;
    }
    return cur;
  }
  return undefined;
}

/** Extract a static string value from a Literal or zero-expression TemplateLiteral. */
export function staticStringValue(node: unknown): string | undefined {
  const inner = unwrapExpr(node);
  if (!inner) return undefined;
  if (inner.type === "Literal" && typeof inner.value === "string") return inner.value;
  if (inner.type === "TemplateLiteral") {
    const exprs = inner.expressions as unknown[] | undefined;
    const quasis = inner.quasis as AstNode[] | undefined;
    if ((!exprs || exprs.length === 0) && quasis && quasis.length === 1) {
      const cooked = (quasis[0]?.value as { cooked?: unknown } | undefined)?.cooked;
      if (typeof cooked === "string") return cooked;
    }
  }
  return undefined;
}

/** Resolve the property name of a MemberExpression (`a.b` or `a["b"]`). */
export function memberPropName(node: AstNode): string | undefined {
  if (node.type !== "MemberExpression") return undefined;
  const prop = node.property as AstNode | undefined;
  if (!prop) return undefined;
  if (!node.computed && prop.type === "Identifier" && typeof prop.name === "string") return prop.name;
  if (node.computed) return staticStringValue(prop);
  return undefined;
}

/** Extract all bound variable names from a pattern (`Identifier`, `ObjectPattern`, `ArrayPattern`). */
export function patternBoundNames(pattern: unknown, out: string[] = []): string[] {
  if (!isAstNode(pattern)) return out;
  if (pattern.type === "Identifier" && typeof pattern.name === "string") {
    out.push(pattern.name);
    return out;
  }
  if (pattern.type === "AssignmentPattern") {
    return patternBoundNames(pattern.left, out);
  }
  if (pattern.type === "RestElement") {
    return patternBoundNames(pattern.argument, out);
  }
  if (pattern.type === "ObjectPattern") {
    const props = (pattern.properties as unknown[] | undefined) ?? [];
    for (const prop of props) {
      if (!isAstNode(prop)) continue;
      if (prop.type === "RestElement") patternBoundNames(prop.argument, out);
      else patternBoundNames(prop.value, out);
    }
    return out;
  }
  if (pattern.type === "ArrayPattern") {
    const elems = (pattern.elements as unknown[] | undefined) ?? [];
    for (const elem of elems) patternBoundNames(elem, out);
    return out;
  }
  return out;
}

/** Map local identifier names in a module to their static import origin. */
export function collectImportedBindings(program: AstNode): Map<string, ImportedBinding> {
  const map = new Map<string, ImportedBinding>();
  const body = (program.body as unknown[] | undefined) ?? [];
  for (const stmt of body) {
    if (!isAstNode(stmt) || stmt.type !== "ImportDeclaration") continue;
    const sourceNode = stmt.source as AstNode | undefined;
    const source = sourceNode && typeof sourceNode.value === "string" ? sourceNode.value : "";
    const declTypeOnly = stmt.importKind === "type";
    const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
    for (const spec of specs) {
      if (!isAstNode(spec)) continue;
      const local = spec.local as AstNode | undefined;
      if (!local || typeof local.name !== "string") continue;
      if (spec.type === "ImportSpecifier") {
        const importedNode = spec.imported as AstNode | undefined;
        const imported =
          importedNode?.type === "Identifier" && typeof importedNode.name === "string"
            ? importedNode.name
            : typeof importedNode?.value === "string"
              ? importedNode.value
              : local.name;
        map.set(local.name, { source, imported, typeOnly: declTypeOnly || spec.importKind === "type" });
      } else if (spec.type === "ImportDefaultSpecifier") {
        map.set(local.name, { source, imported: "default", typeOnly: declTypeOnly });
      } else if (spec.type === "ImportNamespaceSpecifier") {
        map.set(local.name, { source, imported: "*", typeOnly: declTypeOnly });
      }
    }
  }
  return map;
}
