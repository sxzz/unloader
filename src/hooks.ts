import path from 'node:path'
import remapping from '@jridgewell/remapping'
import {
  createFilterForId,
  createFilterForTransform,
  type PluginFilter,
  type TransformHookFilter,
} from './plugin-filter.ts'
import {
  normalizePluginHook,
  type FalsyValue,
  type FunctionPluginHooks,
  type HookFilter,
  type LoadResult,
  type Plugin,
  type PluginContext,
  type ResolvedId,
  type ResolveMeta,
} from './plugin.ts'
import { loadConfig, type UnloaderConfig } from './utils/config.ts'
import { attachSourceMap } from './utils/map.ts'
import { pathToUrl, urlToPath } from './utils/url.ts'
import type {
  LoadFnOutput,
  LoadHookContext,
  ModuleFormat,
  ModuleSource,
  ResolveFnOutput,
  ResolveHookContext,
} from 'node:module'

type NextResolve = (
  specifier: string,
  context?: Partial<ResolveHookContext>,
) => ResolveFnOutput

type NextLoad = (
  url: string,
  context?: Partial<LoadHookContext>,
) => LoadFnOutput

export function createHooks(): {
  init: (
    context: PluginContext,
    inlineConfig?: UnloaderConfig,
  ) => UnloaderConfig
  resolve: (
    specifier: string,
    context: ResolveHookContext,
    nextResolve: NextResolve,
  ) => ResolveFnOutput
  load: (
    url: string,
    context: LoadHookContext,
    nextLoad: NextLoad,
  ) => LoadFnOutput
  deactivate: () => void
} {
  let deactivated = false
  let pluginContext: PluginContext | undefined
  let resolveIdHooks: PreparedHook<'resolveId', PluginFilter>[] = []
  let loadHooks: PreparedHook<'load', PluginFilter>[] = []
  let transformHooks: PreparedHook<'transform', TransformHookFilter>[] = []

  function init(
    context: PluginContext,
    inlineConfig?: UnloaderConfig,
  ): UnloaderConfig {
    pluginContext = context
    let config = inlineConfig || loadConfig()

    for (const plugin of config.plugins || []) {
      const { handler } = normalizePluginHook(plugin, 'options')
      const result: UnloaderConfig | FalsyValue = handler?.call(context, config)
      assertSync(result, plugin.name, 'options')
      config = result || config
    }

    const plugins = config.plugins || []
    for (const plugin of plugins) {
      const { handler } = normalizePluginHook(plugin, 'buildStart')
      const result = handler?.call(context)
      assertSync(result, plugin.name, 'buildStart')
      context.debug(`loaded plugin: %s`, plugin.name)
    }

    resolveIdHooks = prepareHooks(plugins, 'resolveId', (filter) =>
      createFilterForId(filter?.id),
    )
    loadHooks = prepareHooks(plugins, 'load', (filter) =>
      createFilterForId(filter?.id),
    )
    transformHooks = prepareHooks(plugins, 'transform', (filter) =>
      createFilterForTransform(filter?.id, filter?.code),
    )

    return config
  }

  function resolve(
    specifier: string,
    context: ResolveHookContext,
    nextResolve: NextResolve,
  ): ResolveFnOutput {
    if (deactivated || !pluginContext) return nextResolve(specifier, context)

    pluginContext.debug(`resolving %s with context %o`, specifier, context)

    const isRequire =
      !Array.isArray(context.conditions) || context.conditions[0] === 'require'
    const id = urlToPath(specifier)
    const importer = urlToPath(context.parentURL)
    const hookContext = {
      ...pluginContext,
      resolve: createResolve(nextResolve, isRequire, pluginContext.debug),
    }

    for (const { name, handler, filter } of resolveIdHooks) {
      if (filter && !filter(id)) continue

      const result = handler.call(hookContext, id, importer, {
        conditions: context.conditions,
        attributes: context.importAttributes,
      })
      assertSync(result, name, 'resolveId')
      if (!result) continue

      const resolved: ResolvedId =
        typeof result === 'string' ? { id: result } : result
      const output: ResolveFnOutput = {
        url: pathToUrl(isRequire, resolved.id),
        format: resolved.format,
        importAttributes: resolved.attributes || context.importAttributes,
        shortCircuit: true,
      }
      pluginContext.debug(
        `resolved %s to %s with format %s`,
        specifier,
        output.url,
        output.format,
      )
      return output
    }

    return nextResolve(specifier, context)
  }

  function load(
    url: string,
    context: LoadHookContext,
    nextLoad: NextLoad,
  ): LoadFnOutput {
    if (deactivated || !pluginContext) return nextLoad(url, context)

    pluginContext.debug(`load %s with context %o`, url, context)

    const id = urlToPath(url)
    const maps: any[] = []
    let result: LoadFnOutput | undefined

    for (const { name, handler, filter } of loadHooks) {
      if (filter && !filter(id)) continue

      const loadResult = handler.call(pluginContext, id, {
        format: context.format,
        conditions: context.conditions,
        attributes: context.importAttributes,
      })
      assertSync(loadResult, name, 'load')
      if (!loadResult) continue

      const { code, map, format } = toLoadResult(loadResult)
      if (map) maps.unshift(map)
      result = {
        source: code,
        format: (format || context.format || 'module') as ModuleFormat,
        shortCircuit: true,
      }
      break
    }

    result ||= nextLoad(url, context)

    for (const { name, handler, filter } of transformHooks) {
      const code: ModuleSource = result.source || ''
      if (filter && (typeof code !== 'string' || !filter(id, code))) continue

      const transformResult = handler.call(pluginContext, code, id, {
        format: result.format,
        conditions: context.conditions,
        attributes: context.importAttributes,
      })
      assertSync(transformResult, name, 'transform')
      if (!transformResult) continue

      const { code: source, map, format } = toLoadResult(transformResult)
      if (map) maps.unshift(map)
      result = { ...result, source, format: format || result.format }
    }

    if (maps.length && typeof result.source === 'string') {
      result.source = attachSourceMap(
        remapping(maps, () => null),
        result.source,
      )
    }

    return result
  }

  const deactivate = () => {
    deactivated = true
  }

  return { init, resolve, load, deactivate }
}

type PreparedHook<K extends keyof FunctionPluginHooks, F> = {
  name: string
  handler: FunctionPluginHooks[K]
  filter: F | undefined
}

function prepareHooks<K extends 'resolveId' | 'load' | 'transform', F>(
  plugins: Plugin[],
  key: K,
  createFilter: (filter: HookFilter | undefined) => F | undefined,
): PreparedHook<K, F>[] {
  const hooks: PreparedHook<K, F>[] = []
  for (const plugin of plugins) {
    const { handler, filter } = normalizePluginHook(plugin, key) as {
      handler?: FunctionPluginHooks[K]
      filter?: HookFilter
    }
    if (!handler) continue
    hooks.push({ name: plugin.name, handler, filter: createFilter(filter) })
  }
  return hooks
}

function createResolve(
  nextResolve: NextResolve,
  isRequire: boolean,
  debug: PluginContext['debug'],
) {
  return (source: string, importer?: string, options?: ResolveMeta) => {
    if (!path.isAbsolute(source) && importer) {
      source = path.resolve(importer, '..', source)
    }

    try {
      const resolved = nextResolve(pathToUrl(isRequire, source), {
        parentURL: importer,
        conditions: options?.conditions,
        importAttributes: options?.attributes,
      })
      debug(
        'resolved %s to %s with format %s',
        source,
        resolved.url,
        resolved.format,
      )
      return {
        id: urlToPath(resolved.url),
        attributes: resolved.importAttributes,
        format: resolved.format,
      }
    } catch (error) {
      debug('error resolving %s: %o', source, error)
      return null
    }
  }
}

function toLoadResult(value: ModuleSource | LoadResult): LoadResult {
  return typeof value === 'string' ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
    ? { code: value }
    : value
}

function assertSync(value: unknown, plugin: string, hook: string): void {
  if (
    value != null &&
    typeof value === 'object' &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  ) {
    throw new Error(
      `Plugin "${plugin}" returned a Promise from "${hook}" hook. unloader only supports synchronous hooks.`,
    )
  }
}
