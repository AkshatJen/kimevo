/**
 * Kime's hook entries in a Claude Code settings file. Kime owns exactly the entries whose command
 * runs `kime hook`; every other setting and hook is kept as it is.
 */

type HookCommand = { type: string; command: string; timeout?: number }
type HookGroup = { matcher?: string; hooks: HookCommand[] }
export type Settings = { hooks?: Record<string, HookGroup[]>; [key: string]: unknown }

/** event, tool matcher, hook name, timeout in seconds. */
export const KIME_HOOKS: [event: string, matcher: string | undefined, hook: string, timeout: number][] = [
  ['Stop', undefined, 'stop', 1800],
  ['SessionStart', undefined, 'head-move', 120],
  ['UserPromptSubmit', undefined, 'head-move', 120],
  ['PreToolUse', 'Write|Edit|MultiEdit', 'pr-guard', 30],
]

/** Skips silently where `kime` is not installed, so a teammate without it is not affected. */
export function hookCommand(hook: string): string {
  return `command -v kime >/dev/null 2>&1 || exit 0; kime hook ${hook}`
}

export function isKimeCommand(command: string): boolean {
  return /(^|[;&|\s])kime hook /.test(command)
}

/** `settings` without Kime's hook entries; groups and events left empty are dropped. */
export function withoutKimeHooks(settings: Settings): Settings {
  if (settings.hooks === undefined) {
    return settings
  }
  const hooks: Record<string, HookGroup[]> = {}
  for (const [event, groups] of Object.entries(settings.hooks)) {
    const kept = groups
      .map((group) => ({ ...group, hooks: group.hooks.filter((hook) => !isKimeCommand(hook.command)) }))
      .filter((group) => group.hooks.length > 0)
    if (kept.length > 0) {
      hooks[event] = kept
    }
  }
  const { hooks: _dropped, ...rest } = settings
  return Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest
}

/** `settings` with exactly Kime's current hook entries, after the ones already there. */
export function withKimeHooks(settings: Settings): Settings {
  const clean = withoutKimeHooks(settings)
  const hooks: Record<string, HookGroup[]> = { ...(clean.hooks ?? {}) }
  for (const [event, matcher, hook, timeout] of KIME_HOOKS) {
    const group: HookGroup = {
      ...(matcher === undefined ? {} : { matcher }),
      hooks: [{ type: 'command', command: hookCommand(hook), timeout }],
    }
    hooks[event] = [...(hooks[event] ?? []), group]
  }
  return { ...clean, hooks }
}

/** Whether `settings` has every Kime hook entry, as the current version writes it. */
export function hasCurrentKimeHooks(settings: Settings): boolean {
  return KIME_HOOKS.every(([event, matcher, hook]) =>
    (settings.hooks?.[event] ?? []).some(
      (group) => group.matcher === matcher && group.hooks.some((each) => each.command === hookCommand(hook))
    )
  )
}

export function hasAnyKimeHook(settings: Settings): boolean {
  return Object.values(settings.hooks ?? {}).some((groups) =>
    groups.some((group) => group.hooks.some((hook) => isKimeCommand(hook.command)))
  )
}
