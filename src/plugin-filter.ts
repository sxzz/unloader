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

function patternToIdFilter(pattern: StringOrRegExp): PluginFilter {
  if (pattern instanceof RegExp) {
    return (id) => testRegExp(pattern, path.normalize(id))
  }
  const glob =
    pattern.startsWith('**') || path.isAbsolute(pattern)
      ? pattern
      : path.resolve(process.cwd(), pattern)
  const matcher = picomatch(path.normalize(glob), { dot: true })
  return (id) => matcher(path.normalize(id))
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
  if (!idFilter && !codeFilter) return
  const idFilterFn = createFilter(idFilter, patternToIdFilter)
  const codeFilterFn = createFilter(codeFilter, patternToCodeFilter)
  return (id, code) =>
    (!idFilterFn || idFilterFn(id)) && (!codeFilterFn || codeFilterFn(code))
}
