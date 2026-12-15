import assert from 'node:assert'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { code, exclude, id, importerId, include } from '@rolldown/pluginutils'
import MagicString from 'magic-string'
import { createHooks } from '../src/hooks.ts'
import type { Plugin, PluginContext } from '../src/plugin.ts'
import type { UnloaderConfig } from '../src/utils/config.ts'
import type {
  LoadFnOutput,
  LoadHookContext,
  ResolveFnOutput,
  ResolveHookContext,
} from 'node:module'

const importer = path.resolve('/project/main.js')
const esmContext: ResolveHookContext = {
  conditions: ['node', 'import'],
  importAttributes: {},
  parentURL: pathToFileURL(importer).href,
}
const cjsContext: ResolveHookContext = {
  ...esmContext,
  conditions: ['require', 'node'],
}
const loadContext: LoadHookContext = {
  conditions: ['node', 'import'],
  format: 'module',
  importAttributes: {},
}

const nextResolve = (specifier: string): ResolveFnOutput => ({
  url: `next:${specifier}`,
})
const nextLoad = (url: string): LoadFnOutput => ({
  format: 'module',
  source: `/* next:${url} */`,
})

// Hooks are typed as synchronous, so an async one needs a cast.
const asyncHook = (async () => {}) as any

function createContext(): PluginContext {
  return {
    log() {},
    debug() {},
    error(message) {
      throw typeof message === 'string' ? new Error(message) : message
    },
    meta: { unloaderVersion: 'test' },
  }
}

function setup(plugins: Plugin[], config?: Omit<UnloaderConfig, 'plugins'>) {
  const hooks = createHooks()
  const context = createContext()
  const resolvedConfig = hooks.init(context, { ...config, plugins })
  return { ...hooks, context, config: resolvedConfig }
}

describe('init', () => {
  it('lets options hooks replace the config', () => {
    const replaced: UnloaderConfig = { sourcemap: true, plugins: [] }
    const { config } = setup([
      { name: 'keep', options: () => {} },
      { name: 'replace', options: () => replaced },
    ])
    assert.equal(config, replaced)
  })

  it('calls buildStart with the plugin context', () => {
    const thisArgs: PluginContext[] = []
    const { context } = setup([
      {
        name: 'p',
        buildStart() {
          thisArgs.push(this)
        },
      },
    ])
    assert.equal(thisArgs.length, 1)
    assert.equal(thisArgs[0], context)
  })

  for (const hook of ['options', 'buildStart'] as const) {
    it(`throws on async ${hook} hook`, () => {
      assert.throws(
        () => setup([{ name: 'async', [hook]: asyncHook }]),
        /Plugin "async" returned a Promise from "\w+" hook/,
      )
    })
  }
})

describe('resolve', () => {
  it('passes through without matching plugins', () => {
    const { resolve } = setup([{ name: 'empty' }])
    assert.deepEqual(resolve('./a', esmContext, nextResolve), {
      url: 'next:./a',
    })
  })

  it('converts string results to URLs for ESM', () => {
    const target = path.resolve('/project/a.js')
    const { resolve } = setup([{ name: 'p', resolveId: () => target }])
    assert.deepEqual(resolve('./a', esmContext, nextResolve), {
      url: pathToFileURL(target).href,
      format: undefined,
      importAttributes: {},
      shortCircuit: true,
    })
  })

  it('keeps paths for CJS', () => {
    const target = path.resolve('/project/a.js')
    const { resolve } = setup([{ name: 'p', resolveId: () => target }])
    assert.equal(resolve('./a', cjsContext, nextResolve).url, target)
  })

  it('uses format and attributes from object results', () => {
    const { resolve } = setup([
      {
        name: 'p',
        resolveId: () => ({
          id: 'node:fs',
          format: 'builtin',
          attributes: { type: 'json' },
        }),
      },
    ])
    assert.deepEqual(resolve('fs', esmContext, nextResolve), {
      url: 'node:fs',
      format: 'builtin',
      importAttributes: { type: 'json' },
      shortCircuit: true,
    })
  })

  it('passes paths to the hook', () => {
    let args: unknown[] = []
    const { resolve } = setup([
      {
        name: 'p',
        resolveId(...rest) {
          args = rest
        },
      },
    ])
    const specifier = path.resolve('/project/a.js')
    resolve(pathToFileURL(specifier).href, esmContext, nextResolve)
    assert.deepEqual(args, [
      specifier,
      importer,
      { conditions: esmContext.conditions, attributes: {} },
    ])
  })

  it('stops at the first result and skips filtered plugins', () => {
    const calls: string[] = []
    const { resolve } = setup([
      {
        name: 'filtered',
        resolveId: {
          filter: { id: /^virtual:/ },
          handler: () => {
            calls.push('filtered')
            return 'unused'
          },
        },
      },
      {
        name: 'empty',
        resolveId: () => {
          calls.push('empty')
        },
      },
      {
        name: 'match',
        resolveId: () => {
          calls.push('match')
          return 'node:fs'
        },
      },
      {
        name: 'after',
        resolveId: () => {
          calls.push('after')
          return 'node:path'
        },
      },
    ])
    assert.equal(resolve('fs', esmContext, nextResolve).url, 'node:fs')
    assert.deepEqual(calls, ['empty', 'match'])
  })

  it('provides this.resolve relative to the importer', () => {
    let resolved: unknown
    const { resolve } = setup([
      {
        name: 'p',
        resolveId(source, importer, options) {
          if (source !== 'entry') return
          resolved = this.resolve('./dep.js', importer, options)
          return 'node:fs'
        },
      },
    ])
    resolve('entry', esmContext, (specifier, context) => ({
      url: specifier,
      format: 'module',
      importAttributes: context?.importAttributes,
    }))

    const dep = path.resolve('/project/dep.js')
    assert.deepEqual(resolved, {
      id: dep,
      format: 'module',
      attributes: {},
    })
  })

  it('returns null from this.resolve on failure', () => {
    let resolved: unknown
    const { resolve } = setup([
      {
        name: 'p',
        resolveId(source, importer) {
          if (source !== 'entry') return
          resolved = this.resolve('./missing.js', importer)
          return 'node:fs'
        },
      },
    ])
    resolve('entry', esmContext, () => {
      throw new Error('not found')
    })
    assert.equal(resolved, null)
  })

  it('supports composable filters with importerId', () => {
    const { resolve } = setup([
      {
        name: 'p',
        resolveId: {
          filter: [exclude(id(/^x/)), include(importerId(/\/project\//))],
          handler: () => 'node:fs',
        },
      },
    ])
    assert.equal(resolve('a', esmContext, nextResolve).url, 'node:fs')
    assert.equal(resolve('xa', esmContext, nextResolve).url, 'next:xa')
    const otherImporter = {
      ...esmContext,
      parentURL: pathToFileURL(path.resolve('/other/main.js')).href,
    }
    assert.equal(resolve('a', otherImporter, nextResolve).url, 'next:a')
  })

  it('throws on async hook', () => {
    const { resolve } = setup([{ name: 'async', resolveId: asyncHook }])
    assert.throws(
      () => resolve('a', esmContext, nextResolve),
      /returned a Promise from "resolveId" hook/,
    )
  })

  it('passes through after deactivate', () => {
    const { resolve, deactivate } = setup([
      { name: 'p', resolveId: () => 'node:fs' },
    ])
    deactivate()
    assert.equal(resolve('a', esmContext, nextResolve).url, 'next:a')
  })
})

describe('load', () => {
  const url = pathToFileURL(path.resolve('/project/a.js')).href

  it('falls back to nextLoad', () => {
    const { load } = setup([{ name: 'empty', load: () => null }])
    assert.deepEqual(load(url, loadContext, nextLoad), nextLoad(url))
  })

  it('short-circuits with the first result', () => {
    const { load } = setup([
      {
        name: 'filtered',
        load: { filter: { id: /\.ts$/ }, handler: () => 'unused' },
      },
      { name: 'string', load: () => 'export default 1' },
      { name: 'after', load: () => 'unused' },
    ])
    assert.deepEqual(load(url, loadContext, nextLoad), {
      source: 'export default 1',
      format: 'module',
      shortCircuit: true,
    })
  })

  it('uses the format from the result, then the context', () => {
    const { load } = setup([
      {
        name: 'p',
        load: (id) =>
          id.endsWith('.cjs') ? { code: 'code', format: 'commonjs' } : 'code',
      },
    ])
    const cjsUrl = pathToFileURL(path.resolve('/project/a.cjs')).href
    assert.equal(load(cjsUrl, loadContext, nextLoad).format, 'commonjs')
    assert.equal(
      load(url, { ...loadContext, format: 'json' }, nextLoad).format,
      'json',
    )
    assert.equal(
      load(url, { ...loadContext, format: undefined }, nextLoad).format,
      'module',
    )
  })

  it('applies transform hooks in order', () => {
    const { load } = setup([
      { name: 'a', transform: (code) => `${code}a` },
      {
        name: 'b',
        transform: (code) => ({ code: `${code}b`, format: 'commonjs' }),
      },
      { name: 'empty', transform: () => {} },
    ])
    assert.deepEqual(load(url, loadContext, nextLoad), {
      source: `${nextLoad(url).source}ab`,
      format: 'commonjs',
    })
  })

  it('filters transform hooks by id and code', () => {
    const { load } = setup([
      {
        name: 'id',
        transform: { filter: { id: /\.ts$/ }, handler: () => 'id' },
      },
      {
        name: 'code',
        transform: { filter: { code: 'next:' }, handler: () => 'code' },
      },
    ])
    assert.equal(load(url, loadContext, nextLoad).source, 'code')
  })

  it('supports composable filters in load and transform', () => {
    const { load } = setup([
      {
        name: 'p',
        load: { filter: [include(id(/\.ts$/))], handler: () => 'unused' },
        transform: {
          filter: [include(code('next:'))],
          handler: (source) => `${source}!`,
        },
      },
    ])
    assert.equal(
      load(url, loadContext, nextLoad).source,
      `${nextLoad(url).source}!`,
    )
  })

  it('throws on invalid composable filters at init', () => {
    assert.throws(
      () =>
        setup([
          {
            name: 'p',
            load: { filter: [include(importerId(/x/))], handler: () => {} },
          },
        ]),
      /`importerId` filter can only be used with the `resolveId` hook/,
    )
  })

  it('skips filtered transform hooks for non-string sources', () => {
    const source = new Uint8Array([1])
    const { load } = setup([
      {
        name: 'filtered',
        transform: { filter: { id: /.*/ }, handler: () => 'filtered' },
      },
    ])
    const result = load(url, loadContext, () => ({ format: 'module', source }))
    assert.equal(result.source, source)
  })

  it('merges source maps from load and transform', () => {
    const id = path.resolve('/project/a.js')
    const original = 'export const a = 1'
    const addLine = (code: string, line: string) => {
      const s = new MagicString(code).prepend(`${line}\n`)
      return {
        code: s.toString(),
        map: s.generateMap({ source: id, hires: true, includeContent: true }),
      }
    }
    const { load } = setup([
      {
        name: 'p',
        load: () => addLine(original, '// load'),
        transform: (code) => addLine(code as string, '// transform'),
      },
    ])

    const { source } = load(url, loadContext, nextLoad)
    assert(typeof source === 'string')
    const [code, comment] = source.split('\n//# sourceMappingURL=', 2)
    assert.equal(code, `// transform\n// load\n${original}`)

    const map = JSON.parse(
      Buffer.from(comment.split(',', 2)[1], 'base64').toString(),
    )
    assert.deepEqual(map.sourcesContent, [original])
    // the first two lines are generated, the third maps to line 1
    assert.match(map.mappings, /^;;A/)
  })

  it('throws on async hooks', () => {
    for (const hook of ['load', 'transform'] as const) {
      const { load } = setup([{ name: 'async', [hook]: asyncHook }])
      assert.throws(
        () => load(url, loadContext, nextLoad),
        new RegExp(`returned a Promise from "${hook}" hook`),
      )
    }
  })

  it('passes through after deactivate', () => {
    const { load, deactivate } = setup([{ name: 'p', load: () => 'code' }])
    deactivate()
    assert.deepEqual(load(url, loadContext, nextLoad), nextLoad(url))
  })
})
