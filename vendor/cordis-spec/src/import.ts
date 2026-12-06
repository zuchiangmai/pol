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

export function importModule(name: string, baseUrl?: string, getStack?: () => string[]): Promise<any> {
  return composeError(async (info) => {
    info.offset += 3
    if (importer) return await importer(name, baseUrl, {})
    return await import(/* @vite-ignore */ name.startsWith('.') && baseUrl ? new URL(name, baseUrl).href : name)
  }, getStack)
}
