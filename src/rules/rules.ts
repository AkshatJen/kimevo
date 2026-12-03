/**
 * `.kimevo/RULES.md`: the repo's rules, condensed into short bullets an agent keeps in context. Every
 * rule cites where it comes from, so nothing in it is an agent's invention and a rule whose source
 * disappears fails the check:
 *
 *   - Files are kebab-case with a domain suffix. (source: CODING-GUIDELINES.md#Naming)
 *   - Helpers never import the rules. (enforced: apps/api/eslint.config.mjs)
 *
 * `source:` is where the rule is written down: `path`, or `path#fragment`, a heading (its text or
 * slug) or **bold** term in Markdown, a declared symbol in code, text it contains in any other file.
 * `enforced:` is the tool config that enforces it, and must point at the setting: `path#text`, where
 * the text appears in that file as written (`package.json#"test": "vitest run"`). A bullet may carry
 * several citations.
 *
 * The agent drafts `.kimevo/RULES.draft.md`; `kimevo rules accept` checks it and makes it RULES.md.
 */

import { hasSymbol } from '../decisions/anchors'
import type { RepoReader } from '../decisions/records'

export type Citation = { kind: string; ref: string }
export type Rule = { line: number; text: string; citations: Citation[] }

const BULLET = /^(\s*)[-*]\s+(.*)$/
const RULE_CITATIONS = ['source', 'enforced']
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/

/**
 * The `(source: …)` / `(enforced: …)` citations in a rule. Parentheses inside a citation are
 * balanced, so a heading such as `Rules for new code (enforce in reviews)` can be cited as written.
 */
export function citationsIn(text: string, kinds: string[] = RULE_CITATIONS): Citation[] {
  const citations: Citation[] = []
  for (const match of text.matchAll(new RegExp(`\\((${kinds.join('|')}):`, 'g'))) {
    const from = (match.index ?? 0) + match[0].length
    let depth = 1
    let at = from
    while (at < text.length && depth > 0) {
      if (text[at] === '(') {
        depth++
      } else if (text[at] === ')') {
        depth--
      }
      at++
    }
    if (depth === 0) {
      citations.push({ kind: match[1] ?? '', ref: text.slice(from, at - 1).trim() })
    }
  }
  return citations
}

/** The bullets of a rules file, each with its continuation lines joined and its citations. */
export function parseRules(text: string, kinds: string[] = RULE_CITATIONS): Rule[] {
  const rules: Rule[] = []
  let current: Rule | undefined
  let inFence = false
  text.split('\n').forEach((raw, index) => {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      current = undefined
      return
    }
    if (inFence) {
      return
    }
    const bullet = BULLET.exec(raw)
    if (bullet) {
      current = { line: index + 1, text: (bullet[2] ?? '').trim(), citations: [] }
      rules.push(current)
    } else if (current && /^\s+\S/.test(raw)) {
      current.text = `${current.text} ${raw.trim()}`
    } else {
      current = undefined
    }
  })
  for (const rule of rules) {
    rule.citations = citationsIn(rule.text, kinds)
  }
  return rules
}

/** A heading's GitHub-style slug: lower case, punctuation dropped, spaces to hyphens. */
export function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-')
}

/** Whether a Markdown text has a heading whose text or slug is `fragment`. */
export function hasHeading(markdown: string, fragment: string): boolean {
  const wanted = fragment.toLowerCase()
  return markdown.split('\n').some((line) => {
    const heading = HEADING.exec(line)?.[1]
    return heading !== undefined && (heading.toLowerCase() === wanted || slug(heading) === wanted)
  })
}

/** Whether a Markdown text defines `term` in bold, as glossaries do (`**Pharmacy**:`), by its text or slug. */
export function hasBoldTerm(markdown: string, term: string): boolean {
  const wanted = term.toLowerCase()
  return [...markdown.matchAll(/\*\*([^*\n]+)\*\*/g)].some((match) => {
    const bold = (match[1] ?? '').trim()
    return bold.toLowerCase() === wanted || slug(bold) === wanted
  })
}

/** Why `ref` does not resolve in the repo, or undefined when it does. */
export function citationProblem(ref: string, repo: RepoReader): string | undefined {
  const hash = ref.indexOf('#')
  const file = hash === -1 ? ref : ref.slice(0, hash)
  const fragment = hash === -1 ? undefined : ref.slice(hash + 1)
  if (!repo.exists(file)) {
    return `${file} does not exist`
  }
  if (fragment === undefined || fragment === '') {
    return undefined
  }
  const text = repo.read(file)
  const isMarkdown = /\.mdx?$/i.test(file)
  const found = isMarkdown ? hasHeading(text, fragment) || hasBoldTerm(text, fragment) : hasSymbol(file, text, fragment)
  return found ? undefined : `${file} has no ${isMarkdown ? 'heading or bold term' : 'symbol'} "${fragment}"`
}

/** Why an `enforced:` citation does not point at a setting that is there, or undefined when it does. */
export function enforcedProblem(ref: string, repo: RepoReader): string | undefined {
  const hash = ref.indexOf('#')
  const file = hash === -1 ? ref : ref.slice(0, hash)
  if (!repo.exists(file)) {
    return `${file} does not exist`
  }
  const setting = hash === -1 ? '' : ref.slice(hash + 1).trim()
  if (setting === '') {
    return `name the setting that enforces it, as ${file}#<text in that file>`
  }
  return repo.read(file).includes(setting) ? undefined : `${file} does not contain "${setting}"`
}

/** Every problem with a rules file, as `<label>:<line>: <problem>`; empty when it holds. */
export function checkRules(label: string, text: string, repo: RepoReader, maxLines: number): string[] {
  const problems: string[] = []
  const lines = text.trimEnd().split('\n').length
  if (lines > maxLines) {
    problems.push(`${label}: ${lines} lines, past the ${maxLines}-line cap (rules.maxLines); condense it`)
  }
  const rules = parseRules(text)
  if (rules.length === 0) {
    problems.push(`${label}: no rules (bullets starting with "- ")`)
  }
  for (const rule of rules) {
    if (rule.citations.length === 0) {
      problems.push(`${label}:${rule.line}: cites nothing; add (source: path#heading) or (enforced: path#setting)`)
    }
    for (const citation of rule.citations) {
      const problem = citation.kind === 'enforced' ? enforcedProblem(citation.ref, repo) : citationProblem(citation.ref, repo)
      if (problem !== undefined) {
        problems.push(`${label}:${rule.line}: ${citation.kind} ${citation.ref}: ${problem}`)
      }
    }
  }
  return problems
}

/** Rules text ready to sit under a `##` heading in another file: its own headings one level down, any `# title` dropped. */
export function embeddable(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^#\s/.test(line))
    .map((line) => (/^#{2,5}\s/.test(line) ? `#${line}` : line))
    .join('\n')
    .trim()
}
