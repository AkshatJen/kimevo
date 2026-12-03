/** API operations: GraphQL operations from SDL files, and OpenAPI operations from spec files. */

import { parse } from 'yaml'

export type Operation = { name: string; kind: 'query' | 'mutation' | 'subscription' | 'http'; source: string }

const ROOT_TYPES: Record<string, Operation['kind']> = { query: 'query', mutation: 'mutation', subscription: 'subscription' }

/** `text` without balanced `( … )` groups: field arguments and directive arguments. */
function withoutParens(text: string): string {
  let current = text
  for (;;) {
    const next = current.replace(/\([^()]*\)/g, '')
    if (next === current) {
      return current
    }
    current = next
  }
}

/** Operations declared on `type Query/Mutation/Subscription` (and `extend type`) in an SDL file. */
export function graphqlOperations(sdl: string, source: string): Operation[] {
  const text = sdl
    .replace(/"""[\s\S]*?"""/g, '')
    .replace(/"[^"\n]*"/g, '""')
    .replace(/#[^\n]*/g, '')
  const operations: Operation[] = []
  for (const block of text.matchAll(/\b(?:extend\s+)?type\s+(Query|Mutation|Subscription)\b[^{]*\{/g)) {
    const kind = ROOT_TYPES[(block[1] ?? '').toLowerCase()]
    if (kind === undefined) {
      continue
    }
    // The body runs to the brace that closes the type; default values may hold braces of their own.
    const start = (block.index ?? 0) + block[0].length
    let depth = 1
    let at = start
    while (at < text.length && depth > 0) {
      depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0
      at++
    }
    for (const field of withoutParens(text.slice(start, at - 1)).matchAll(/([A-Za-z_]\w*)\s*:/g)) {
      operations.push({ name: field[1] ?? '', kind, source })
    }
  }
  return operations
}

/** Operations of an OpenAPI spec (YAML or JSON): `operationId`, or `METHOD /path` when it has none. */
export function openapiOperations(text: string, source: string): Operation[] {
  let spec: unknown
  try {
    spec = parse(text)
  } catch {
    return []
  }
  const doc = (spec ?? {}) as { openapi?: unknown; swagger?: unknown; paths?: Record<string, Record<string, { operationId?: string }>> }
  if ((doc.openapi === undefined && doc.swagger === undefined) || typeof doc.paths !== 'object' || doc.paths === null) {
    return []
  }
  const methods = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options']
  return Object.entries(doc.paths).flatMap(([route, item]) =>
    Object.entries(item ?? {})
      .filter(([method]) => methods.includes(method))
      .map(([method, operation]) => ({
        name: operation?.operationId ?? `${method.toUpperCase()} ${route}`,
        kind: 'http' as const,
        source,
      }))
  )
}
