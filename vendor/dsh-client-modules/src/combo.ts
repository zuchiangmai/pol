/** Absolute route prefix serving every plugin resource. */
const PLUGIN_ROUTE = '/plugins'

/** Combo query addressing one ordered plugin-file list. */
function comboSearch(ids: readonly string[], rev: string, sourceMap = false): string {
  const resources = ids.map(id => `${id}/client.js${sourceMap ? '.map' : ''}`).join(',')
  return `??${resources}&rev=${rev}`
}

/** Absolute route URL for one combo resource. */
function comboUrl(ids: readonly string[], rev: string, sourceMap = false): string {
  return `${PLUGIN_ROUTE}/${comboSearch(ids, rev, sourceMap)}`
}

/**
 * Browser reference to one combo resource: app-owned browser routes are
 * document-relative, so the route key's leading slash is stripped here, at the
 * boundary between the two halves. See scripts/verify-client-route-resolution.ts.
 */
function comboReference(ids: readonly string[], rev: string, sourceMap = false): string {
  return comboUrl(ids, rev, sourceMap).slice(1)
}

export { comboReference }
