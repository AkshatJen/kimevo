/**
 * Kimevo owns only a marked section of a shared file (an agent instructions file, git's exclude
 * file), so re-running init refreshes that section and leaves everything around it alone.
 */

export type Markers = { start: string; end: string }

export const MARKDOWN: Markers = {
  start: '<!-- kimevo:start (managed by `kimevo init`; edits inside are overwritten) -->',
  end: '<!-- kimevo:end -->',
}

export const HASH: Markers = {
  start: '# kimevo:start (managed by `kimevo init`)',
  end: '# kimevo:end',
}

function bounds(text: string, markers: Markers): { from: number; to: number } | undefined {
  const from = text.indexOf(markers.start)
  const endAt = from === -1 ? -1 : text.indexOf(markers.end, from)
  return endAt === -1 ? undefined : { from, to: endAt + markers.end.length }
}

/** The body between the markers, or undefined when the text has no section. */
export function readSection(text: string, markers: Markers): string | undefined {
  const found = bounds(text, markers)
  return found === undefined
    ? undefined
    : text.slice(found.from + markers.start.length, found.to - markers.end.length).trim()
}

/** `text` with the section's body set to `body`: replaced in place, or appended after a blank line. */
export function upsertSection(text: string, body: string, markers: Markers): string {
  const section = `${markers.start}\n${body.trim()}\n${markers.end}`
  const found = bounds(text, markers)
  if (found !== undefined) {
    return text.slice(0, found.from) + section + text.slice(found.to)
  }
  const head = text.trimEnd()
  return head === '' ? `${section}\n` : `${head}\n\n${section}\n`
}

/** `text` without the section (and the blank line it was appended after). */
export function removeSection(text: string, markers: Markers): string {
  const found = bounds(text, markers)
  if (found === undefined) {
    return text
  }
  const before = text.slice(0, found.from).trimEnd()
  const after = text.slice(found.to).replace(/^\n+/, '')
  return before === '' ? after : after === '' ? `${before}\n` : `${before}\n\n${after}`
}
