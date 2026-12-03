/**
 * Tables and their columns, from `CREATE TABLE` / `ALTER TABLE` in SQL files, and the tables a piece
 * of code names in its SQL strings.
 */

export type Table = { name: string; columns: string[]; source: string }

/** `public.appointments` / `"appointments"` → `appointments`. */
function bare(name: string): string {
  const last = name.split('.').pop() ?? name
  return last.replace(/"/g, '').toLowerCase()
}

const NOT_COLUMNS = /^(constraint|primary|foreign|unique|check|exclude|like)\b/i

/** The body between the parenthesis at `open` and its match. */
function parenthesised(sql: string, open: number): string {
  let depth = 0
  for (let at = open; at < sql.length; at++) {
    if (sql[at] === '(') {
      depth++
    } else if (sql[at] === ')') {
      depth--
      if (depth === 0) {
        return sql.slice(open + 1, at)
      }
    }
  }
  return sql.slice(open + 1)
}

/** Splits a column list on top-level commas. */
function topLevelParts(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < body.length; at++) {
    if (body[at] === '(') {
      depth++
    } else if (body[at] === ')') {
      depth--
    } else if (body[at] === ',' && depth === 0) {
      parts.push(body.slice(start, at))
      start = at + 1
    }
  }
  parts.push(body.slice(start))
  return parts.map((part) => part.trim()).filter((part) => part !== '')
}

const stripComments = (sql: string): string => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

/**
 * Applies one SQL file's table statements, in order, to `tables`. `drops: false` ignores DROP TABLE:
 * for DDL found in code strings, whose order in the file is not the order it runs in (a reset that
 * drops a table before creating it again).
 */
export function applySql(tables: Map<string, Table>, sql: string, source: string, options: { drops?: boolean } = {}): void {
  const text = stripComments(sql)
  const statement = /\b(CREATE\s+(?:UNLOGGED\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE(?:\s+IF\s+EXISTS)?(?:\s+ONLY)?|DROP\s+TABLE(?:\s+IF\s+EXISTS)?)\s+([\w."]+)/gi
  for (const match of text.matchAll(statement)) {
    const verb = (match[1] ?? '').toUpperCase()
    const name = bare(match[2] ?? '')
    const after = (match.index ?? 0) + match[0].length
    if (verb.startsWith('CREATE')) {
      const open = text.indexOf('(', after)
      const columns =
        open === -1 || /;/.test(text.slice(after, open))
          ? []
          : topLevelParts(parenthesised(text, open))
              .filter((part) => !NOT_COLUMNS.test(part))
              .map((part) => bare(part.split(/\s+/)[0] ?? ''))
      tables.set(name, { name, columns, source })
    } else if (verb.startsWith('DROP')) {
      if (options.drops !== false) {
        tables.delete(name)
      }
    } else {
      const end = text.indexOf(';', after)
      const body = text.slice(after, end === -1 ? undefined : end)
      const table = tables.get(name)
      if (table === undefined) {
        continue
      }
      for (const add of body.matchAll(/\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\w"]+)/gi)) {
        const column = bare(add[1] ?? '')
        if (!['constraint', 'primary', 'foreign', 'unique', 'check'].includes(column) && !table.columns.includes(column)) {
          table.columns.push(column)
        }
      }
      for (const drop of body.matchAll(/\bDROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?([\w"]+)/gi)) {
        const column = bare(drop[1] ?? '')
        table.columns = table.columns.filter((each) => each !== column)
      }
      const renamed = /\bRENAME\s+TO\s+([\w."]+)/i.exec(body)
      if (renamed) {
        tables.delete(name)
        tables.set(bare(renamed[1] ?? ''), { ...table, name: bare(renamed[1] ?? '') })
      }
    }
  }
}

/** The known tables a string of SQL reads or writes. */
export function tablesIn(text: string, known: ReadonlySet<string>): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:ONLY\s+)?([\w."]+)/gi)) {
    const name = bare(match[1] ?? '')
    if (known.has(name)) {
      found.add(name)
    }
  }
  return [...found]
}
