import path from 'node:path'
import process from 'node:process'
import { toArray, type Arrayable } from '@antfu/utils'
import picomatch from 'picomatch'

export type StringOrRegExp = string | RegExp

export type StringFilter<Value = StringOrRegExp> =
  | Arrayable<Value>
  | {
      include?: Arrayable<Value> | undefined
      exclude?: Arrayable<Value> | undefined
    }

export type PluginFilter = (input: string) => boolean
export type TransformHookFilter = (id: string, code: string) => boolean

function testRegExp(pattern: RegExp, input: string): boolean {
  const result = pattern.test(input)
  // global and sticky regexps are stateful
  pattern.lastIndex = 0
  return result
}

// Matches unplugin: ids and globs always use `/`, so filters behave the same on
// every platform.
function normalize(id: string): string {
  return id.replaceAll('\\', '/')
}

const ABSOLUTE_PATH_REGEX = /^(?:\/|(?:[A-Z]:)?[/\\|])/i
function isAbsolute(id: string): boolean {
  return ABSOLUTE_PATH_REGEX.test(id)
}

// A project path like `Copy (1)` or `[id]` must stay literal when it becomes
// the base of a glob
const GLOB_METACHARS_REGEX = /[\\^$*+?.()|[\]{}]/g
const DOT_SLASH_REGEX = /^\.\//

function getMatcherString(glob: string, cwd: string): string {
  if (glob.startsWith('**') || isAbsolute(glob)) return normalize(glob)

  const base = normalize(path.resolve(cwd)).replaceAll(
    GLOB_METACHARS_REGEX,
    String.raw`\$&`,
  )
  return `${base}/${normalize(glob).replace(DOT_SLASH_REGEX, '')}`
}

function patternToIdFilter(pattern: StringOrRegExp): PluginFilter {
  if (pattern instanceof RegExp) {
    return (id) => testRegExp(pattern, normalize(id))
  }
  const matcher = picomatch(getMatcherString(pattern, process.cwd()), {
    dot: true,
  })
  return (id) => matcher(normalize(id))
}

function patternToCodeFilter(pattern: StringOrRegExp): PluginFilter {
  if (pattern instanceof RegExp) {
    return (code) => testRegExp(pattern, code)
  }
  return (code) => code.includes(pattern)
}

function createFilter(
  filter: StringFilter | undefined,
  patternToFilter: (pattern: StringOrRegExp) => PluginFilter,
): PluginFilter | undefined {
  if (!filter) return

  let include: StringOrRegExp[] | undefined
  let exclude: StringOrRegExp[] | undefined
  if (
    typeof filter === 'string' ||
    filter instanceof RegExp ||
    Array.isArray(filter)
  ) {
    include = toArray(filter)
  } else {
    include = filter.include ? toArray(filter.include) : undefined
    exclude = filter.exclude ? toArray(filter.exclude) : undefined
  }
  if (!include && !exclude) return

  const includeFilters = include?.map(patternToFilter)
  const excludeFilters = exclude?.map(patternToFilter)
  return (input) => {
    if (excludeFilters?.some((filter) => filter(input))) return false
    if (!includeFilters?.length) return true
    return includeFilters.some((filter) => filter(input))
  }
}

export function createFilterForId(
  filter: StringFilter | undefined,
): PluginFilter | undefined {
  return createFilter(filter, patternToIdFilter)
}

export function createFilterForTransform(
  idFilter: StringFilter | undefined,
  codeFilter: StringFilter | undefined,
): TransformHookFilter | undefined {
  const idFilterFn = createFilter(idFilter, patternToIdFilter)
  const codeFilterFn = createFilter(codeFilter, patternToCodeFilter)
  if (!idFilterFn && !codeFilterFn) return
  return (id, code) =>
    (!idFilterFn || idFilterFn(id)) && (!codeFilterFn || codeFilterFn(code))
}
