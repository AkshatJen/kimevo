/**
 * File-based HTTP routes, where the file's path is the URL: Next.js's app router
 * (`app/**\/route.ts` exporting `GET`, `POST`, …) and pages router (`pages/api/**`). Each route is an
 * API operation named `METHOD /path`, implemented by its own file.
 */

import type { Operation } from './api'

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const APP_ROUTE = /(?:^|\/)app\/((?:.*\/)?)route\.(?:ts|tsx|js|jsx|mjs)$/
const PAGES_API = /(?:^|\/)pages\/(api(?:\/.*)?)\.(?:ts|tsx|js|jsx|mjs)$/

/** URL segments of a folder path: route groups `(x)`, parallel slots `@x` and private `_x` folders are not part of it. */
function urlOf(folders: string): string {
  const segments = folders.split('/').filter((segment) => segment !== '' && !/^\(.*\)$/.test(segment) && !segment.startsWith('@'))
  return `/${segments.join('/')}`
}

/**
 * The operations a file defines, if it is a route: one per exported HTTP method for an app-router
 * `route.ts`; `ANY` for a pages-router API file, whose handler picks the method at run time.
 */
export function routeOperations(file: string, exports: string[]): Operation[] {
  const app = APP_ROUTE.exec(file)
  if (app) {
    const folders = app[1] ?? ''
    if (folders.split('/').some((segment) => segment.startsWith('_'))) {
      return []
    }
    return METHODS.filter((method) => exports.includes(method)).map((method) => ({ name: `${method} ${urlOf(folders)}`, kind: 'http', source: file }))
  }
  const pages = PAGES_API.exec(file)
  if (pages && exports.includes('default')) {
    const route = (pages[1] ?? '').replace(/\/index$/, '')
    return [{ name: `ANY ${urlOf(route)}`, kind: 'http', source: file }]
  }
  return []
}
