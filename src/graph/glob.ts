/** Minimal globs for config: `**` any folders, `*` any characters but `/`, `?` one character. */

export function globToRegExp(glob: string): RegExp {
  let pattern = ''
  for (let at = 0; at < glob.length; at++) {
    const char = glob[at] ?? ''
    if (char === '*' && glob[at + 1] === '*') {
      // `**/` matches zero or more folders; a trailing `**` matches anything.
      if (glob[at + 2] === '/') {
        pattern += '(?:.*/)?'
        at += 2
      } else {
        pattern += '.*'
        at += 1
      }
    } else if (char === '*') {
      pattern += '[^/]*'
    } else if (char === '?') {
      pattern += '[^/]'
    } else {
      pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${pattern}$`)
}

export function matcher(globs: string[]): (file: string) => boolean {
  const patterns = globs.map(globToRegExp)
  return (file) => patterns.some((pattern) => pattern.test(file))
}
