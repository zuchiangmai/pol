import { composeError } from 'cordis'

export class ModuleNotFoundError extends Error {
  name = 'ModuleNotFoundError'
  code = 'ERR_MODULE_NOT_FOUND'

  constructor(public specifier: string, message: string) {
    super(message)
  }
}

export type Importer = (specifier: string, parentURL: string | undefined, importAttributes: Record<string, string>) => Promise<any>

let importer: Importer | undefined

export function getImporter() {
  return importer
}

export function setImporter(value: Importer | undefined) {
  const previous = importer
  importer = value
  return previous
}

/** Get the component exported by a module namespace. */
export function unwrapExports(exports: any) {
  if (exports === null || exports === undefined) return exports
  exports = exports.default ?? exports
  if (!exports?.__esModule) return exports
  return exports.default ?? exports
}

function defaultBase() {
  const runtime = (globalThis as { process?: { cwd?: () => string } }).process
  if (!runtime?.cwd) return import.meta.url
  const base = new URL('file:///')
  base.pathname = runtime.cwd().replace(/\\/g, '/').replace(/%/g, '%25') + '/'
  return base.href
}

function asPath(path: string) {
  if (!path.startsWith('file:')) return path.replace(/\\/g, '/')
  return decodeURIComponent(new URL(path).pathname).replace(/^\/(?=[a-z]:\/)/i, '')
}

export function importModule(name: string, baseUrl?: string, getStack?: () => string[]): Promise<any> {
  const anchor = baseUrl ?? defaultBase()
  const parent = importer ? anchor : import.meta.url
  return composeError(async (info) => {
    info.offset += 3
    if (importer) return await importer(name, baseUrl, {})
    return await import(/* @vite-ignore */ name.startsWith('.') ? new URL(name, anchor).href : name)
  }, getStack).catch((error: unknown) => {
    if (!(error instanceof Error) || Reflect.get(error, 'code') !== 'ERR_MODULE_NOT_FOUND') throw error
    const [first, ...hints] = error.message.split('\n')
    const match = first.match(/^(Cannot find (?:module|package) '.*') imported from (.*)$/)
    if (!match || asPath(match[2]) !== asPath(parent)) throw error
    const result = new ModuleNotFoundError(name, [match[1], ...hints].join('\n'))
    const frames = getStack?.() ?? []
    if (frames.length) result.stack = [`${result.name}: ${result.message}`, ...frames].join('\n')
    throw result
  })
}
