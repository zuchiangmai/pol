import { composeError } from 'cordis'
import { builtin } from './builtin.ts'

interface NodeModuleBuiltin {
  createRequire(filename: string | URL): (id: string) => any
}

interface NodePathBuiltin {
  normalize(path: string): string
}

interface NodeUrlBuiltin {
  fileURLToPath(url: string | URL): string
  pathToFileURL(path: string): URL
}

interface NodeProcessLike {
  platform?: string
  execArgv?: string[]
  cwd?: () => string
}

const getProcess = (): NodeProcessLike | undefined => (globalThis as { process?: NodeProcessLike }).process

// A Windows drive-letter path, e.g. `C:\app\component.js` or `C:/app/component.js`.
const driveLetter = /^[A-Za-z]:[\\/]/

// Node names the modules only in the message:
// `Cannot find (module|package) '<target>' imported from <parent>`
function parseNotFound(error: any) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND' || typeof error.message !== 'string') return
  const [first, ...hints] = error.message.split('\n') as string[]
  const match = first.match(/^(Cannot find (?:module|package) '.*') imported from (.*)$/)
  if (match) return { description: match[1], parent: match[2], hints }
}

// A host such as Vite names the parent with forward slashes on Windows.
function toPath(url: string) {
  try {
    const nodeUrl = builtin<NodeUrlBuiltin>('node:url')
    const nodePath = builtin<NodePathBuiltin>('node:path')
    if (url.startsWith('file:') && nodeUrl) return nodeUrl.fileURLToPath(url)
    return nodePath ? nodePath.normalize(url) : url
  } catch {
    return url
  }
}

export class ModuleNotFoundError extends Error {
  name = 'ModuleNotFoundError'
  code = 'ERR_MODULE_NOT_FOUND'

  constructor(public specifier: string, message: string) {
    super(message)
  }
}

/** The `import` method of Node's internal ESM loader. */
export type Importer = (specifier: string, parentURL: string | undefined, importAttributes: Record<string, string>) => Promise<any>

/**
 * Get the importer of Node's internal ESM loader, through `--expose-internals`
 * or `node-addon-require-builtin`, or `undefined` when it is unreachable.
 */
function resolveImporter(): Importer | undefined {
  const nodeModule = builtin<NodeModuleBuiltin>('node:module')
  const proc = getProcess()
  if (!nodeModule || !proc) return
  const require = nodeModule.createRequire(import.meta.url)
  const id = 'internal/modules/esm/loader'
  let internal: any
  if (proc.execArgv?.includes('--expose-internals')) {
    try {
      internal = require(id)
    } catch {}
  }
  if (!internal) {
    try {
      internal = require('node-addon-require-builtin').requireBuiltin(id)
    } catch {}
  }
  const loader = internal?.getOrInitializeCascadedLoader?.()
  if (typeof loader?.import === 'function') return loader.import.bind(loader)
}

// `null` until resolved
let importer: Importer | undefined | null = null

/** The importer through which components are imported, if any. */
export function getImporter() {
  if (importer === null) importer = resolveImporter()
  return importer
}

/**
 * Replace the importer; `undefined` imports with the dynamic `import()`.
 * @returns the previous importer.
 */
export function setImporter(value: Importer | undefined) {
  const previous = getImporter()
  importer = value
  return previous
}

/** Get the component exported by a module namespace. */
export function unwrapExports(exports: any) {
  if (exports === null || exports === undefined) return exports
  exports = exports.default ?? exports
  // https://github.com/evanw/esbuild/issues/2623
  // https://esbuild.github.io/content-types/#default-interop
  if (!exports?.__esModule) return exports
  return exports.default ?? exports
}

/**
 * Import the module named by a spec. A relative name is resolved against
 * `baseUrl`, which defaults to the working directory. A bare name is resolved
 * from `baseUrl` through the importer, and otherwise from this package.
 */
export function importModule(name: string, baseUrl?: string, getStack?: () => string[]): Promise<any> {
  const proc = getProcess()
  const nodeUrl = builtin<NodeUrlBuiltin>('node:url')
  if (proc?.platform === 'win32' && nodeUrl && driveLetter.test(name)) {
    name = nodeUrl.pathToFileURL(name).href
  }
  let parent: string | undefined
  return composeError(async (info) => {
    info.offset += 3
    const current = getImporter()
    const anchor = baseUrl ?? (proc?.cwd && nodeUrl ? nodeUrl.pathToFileURL(proc.cwd() + '/').href : undefined)
    if (current) {
      parent = anchor
      return await current(name, baseUrl, {})
    } else {
      parent = import.meta.url
      return await import(/* @vite-ignore */ name.startsWith('.') ? new URL(name, anchor).href : name)
    }
  }, getStack).catch((error: unknown) => {
    const notFound = parseNotFound(error)
    if (!notFound) throw error
    if (!parent || toPath(notFound.parent) !== toPath(parent)) throw error
    const result = new ModuleNotFoundError(name, [notFound.description, ...notFound.hints].join('\n'))
    const frames = getStack?.() ?? []
    if (frames.length) result.stack = [`${result.name}: ${result.message}`, ...frames].join('\n')
    throw result
  })
}
