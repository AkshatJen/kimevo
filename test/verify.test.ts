import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { DEFAULTS, type KimevoConfig, merge } from '../src/config'
import { changedSteps, fullSteps, projectOf, type Step, stepsFromScripts, suitesNotRun } from '../src/verify'

const ROOT = '/repo'
const PROJECTS = new Set(['apps/api', 'apps/web', 'tools/explorer'])
const hasPackageJson = (dir: string): boolean => PROJECTS.has(dir)

function names(steps: Step[]): string[] {
  return steps.map((step) => step.name)
}

function commandOf(step: Step | undefined): string[] {
  return step && 'command' in step ? step.command : []
}

describe('projectOf', () => {
  it('finds the nearest folder with a package.json', () => {
    expect(projectOf('apps/api/src/orders/cancel.ts', hasPackageJson)).toBe('apps/api')
    expect(projectOf('tools/explorer/src/lib/x.ts', hasPackageJson)).toBe('tools/explorer')
  })

  it('falls back to the repo root', () => {
    expect(projectOf('scripts/build.ts', hasPackageJson)).toBe('')
    expect(projectOf('README.md', hasPackageJson)).toBe('')
  })
})

describe('stepsFromScripts', () => {
  it('typechecks, lints the changed files and runs related Jest tests', () => {
    const steps = stepsFromScripts(ROOT, 'apps/api', ['apps/api/src/main.ts'], {
      typecheck: 'tsc --noEmit',
      lint: 'eslint --max-warnings=0 .',
      test: 'jest',
    })
    expect(names(steps)).toEqual(['typecheck apps/api', 'lint apps/api', 'test apps/api (related)'])
    expect(commandOf(steps[1])).toContain('/repo/apps/api/src/main.ts')
    expect(commandOf(steps[2])).toEqual(expect.arrayContaining(['npm', 'run', 'test', '--', '--findRelatedTests']))
  })

  it('runs the whole suite of a project whose tests are not Jest', () => {
    const steps = stepsFromScripts(ROOT, 'tools/explorer', ['tools/explorer/src/a.ts'], {
      lint: 'oxlint',
      test: "tsx --test 'src/**/*.test.ts'",
    })
    expect(steps.map((step) => commandOf(step).join(' '))).toEqual(['npm run lint', 'npm run test'])
  })

  it('passes arguments without "--" for pnpm', () => {
    const steps = stepsFromScripts(ROOT, 'apps/api', ['apps/api/a.ts'], { test: 'jest' }, 'pnpm')
    expect(commandOf(steps[0]).slice(0, 4)).toEqual(['pnpm', 'run', 'test', '--findRelatedTests'])
  })
})

describe('changedSteps', () => {
  const config: KimevoConfig = merge(DEFAULTS, {
    verify: {
      projects: {
        '': [
          { name: 'typecheck root', command: ['npx', 'tsc', '--noEmit'] },
          { name: 'typecheck tests', command: ['npx', 'tsc', '-p', 'tests'], when: ['tests/'] },
          { name: 'lint root', command: ['npx', 'eslint', '{files}'] },
        ],
      },
    },
  })
  const scripts = (): Record<string, string> => ({ typecheck: 'tsc', test: 'vitest' })

  it('runs nothing when no code changed', () => {
    expect(changedSteps(ROOT, ['apps/web/public/de.json', 'README.md'], config, hasPackageJson, scripts)).toEqual([])
  })

  it('uses configured steps for a project, expanding {files} and honouring when', () => {
    const steps = changedSteps(ROOT, ['scripts/a.ts'], config, hasPackageJson, scripts)
    expect(names(steps)).toEqual(['typecheck root', 'lint root'])
    expect(commandOf(steps[1])).toEqual(['npx', 'eslint', '/repo/scripts/a.ts'])
    const withTests = changedSteps(ROOT, ['scripts/a.ts', 'tests/b.ts'], config, hasPackageJson, scripts)
    expect(names(withTests)).toEqual(['typecheck root', 'typecheck tests', 'lint root'])
  })

  it('derives steps from package.json scripts for other projects, project by project', () => {
    const steps = changedSteps(ROOT, ['apps/web/a.tsx', 'apps/api/b.ts'], config, hasPackageJson, scripts)
    expect(names(steps)).toEqual(['typecheck apps/api', 'test apps/api', 'typecheck apps/web', 'test apps/web'])
  })

  it('adds the verify.full steps when code changed, once by name', () => {
    const withFull = merge(DEFAULTS, {
      verify: { full: [{ name: 'tsc', command: ['npx', 'tsc', '--noEmit'] }, { name: 'test apps/web', command: ['x'] }] },
    })
    expect(names(changedSteps(ROOT, ['apps/web/a.tsx'], withFull, hasPackageJson, scripts))).toEqual(['typecheck apps/web', 'test apps/web', 'tsc'])
    expect(changedSteps(ROOT, ['README.md'], withFull, hasPackageJson, scripts)).toEqual([])
  })
})

describe('suitesNotRun', () => {
  const config: KimevoConfig = merge(DEFAULTS, {
    verify: {
      suites: {
        api: { steps: [], affects: ['apps/api/'] },
        e2e: { steps: [] },
      },
    },
  })

  it('names suites the change may affect that were not asked for', () => {
    expect(suitesNotRun(config, [], ['apps/web/a.ts'])).toEqual(['e2e'])
    expect(suitesNotRun(config, [], ['apps/api/a.ts'])).toEqual(['api', 'e2e'])
    expect(suitesNotRun(config, ['api'], 'all')).toEqual(['e2e'])
  })
})

describe('merge', () => {
  it('merges objects key by key and replaces arrays whole', () => {
    const merged = merge(DEFAULTS, { size: { max: 900 }, baseRefs: ['origin/develop'] })
    expect(merged.size.max).toBe(900)
    expect(merged.size.warn).toBe(DEFAULTS.size.warn)
    expect(merged.baseRefs).toEqual(['origin/develop'])
  })
})

describe('fullSteps', () => {
  it('runs the detected scripts plus verify.full, which replaces a step of the same name', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'kimevo-full-'))
    try {
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', test: 'vitest run' } }))
      const config = merge(DEFAULTS, {
        verify: { full: [{ name: 'typecheck', command: ['npx', 'tsc', '--noEmit'] }, { name: 'lint', command: ['npx', 'eslint', '--max-warnings=0', '.'] }] },
      })
      const steps = fullSteps(root, config)
      expect(names(steps)).toEqual(['lint', 'test', 'typecheck'])
      expect(commandOf(steps[0])).toEqual(['npx', 'eslint', '--max-warnings=0', '.'])
      expect(commandOf(steps[1])).toEqual(['npm', 'run', 'test'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
