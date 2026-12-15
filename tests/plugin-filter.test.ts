import assert from 'node:assert'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import {
  and,
  code,
  exclude,
  id,
  importerId,
  include,
  moduleType,
  not,
  or,
  query,
} from '@rolldown/pluginutils'
import {
  createFilterForId,
  createFilterForTransform,
  createIdFilter,
  normalizeObjectHook,
} from '../src/plugin-filter.ts'

describe('createFilterForId', () => {
  it('returns undefined without patterns', () => {
    assert.equal(createFilterForId(undefined), undefined)
    assert.equal(createFilterForId({}), undefined)
  })

  it('matches a single RegExp', () => {
    const filter = createFilterForId(/\.ts$/)!
    assert(filter('/a/b.ts'))
    assert(!filter('/a/b.js'))
  })

  it('resets lastIndex of global RegExp', () => {
    const filter = createFilterForId(/\.ts$/g)!
    assert(filter('/a/b.ts'))
    assert(filter('/a/b.ts'))
  })

  it('matches any pattern in an array', () => {
    const filter = createFilterForId([/\.ts$/, /\.js$/])!
    assert(filter('/a/b.ts'))
    assert(filter('/a/b.js'))
    assert(!filter('/a/b.css'))
  })

  it('matches everything with an empty include list', () => {
    const filter = createFilterForId([])!
    assert(filter('/a/b.ts'))
  })

  it('lets exclude take precedence over include', () => {
    const filter = createFilterForId({
      include: /\.ts$/,
      exclude: [/\.d\.ts$/],
    })!
    assert(filter('/a/b.ts'))
    assert(!filter('/a/b.d.ts'))
    assert(!filter('/a/b.js'))
  })

  it('matches everything not excluded with only exclude', () => {
    const filter = createFilterForId({ exclude: /node_modules/ })!
    assert(filter('/a/b.ts'))
    assert(!filter('/node_modules/a/b.ts'))
  })

  it('resolves relative globs against cwd', () => {
    const filter = createFilterForId('src/**/*.ts')!
    assert(filter(path.resolve('src/a/b.ts')))
    assert(!filter(path.resolve('tests/a/b.ts')))
    assert(!filter(path.resolve('src/a/b.js')))
  })

  it('keeps absolute and ** globs as is', () => {
    const absolute = createFilterForId(path.resolve('/root/*.ts'))!
    assert(absolute(path.resolve('/root/a.ts')))
    assert(!absolute(path.resolve('/other/a.ts')))

    const anywhere = createFilterForId('**/*.ts')!
    assert(anywhere(path.resolve('/any/where/a.ts')))
  })

  it('matches dotfiles with globs', () => {
    const filter = createFilterForId('**/*.ts')!
    assert(filter(path.resolve('/a/.hidden/b.ts')))
  })

  it('normalizes backslashes in ids and globs', () => {
    const regex = createFilterForId(/\/src\/a\.ts$/)!
    assert(regex(String.raw`C:\proj\src\a.ts`))

    const glob = createFilterForId(String.raw`C:\proj\src\*.ts`)!
    assert(glob(String.raw`C:\proj\src\a.ts`))
    assert(glob('C:/proj/src/a.ts'))
    assert(!glob(String.raw`C:\proj\tests\a.ts`))
  })

  it('strips a leading ./ from relative globs', () => {
    const filter = createFilterForId('./src/*.ts')!
    assert(filter(path.resolve('src/a.ts')))
  })

  it('keeps glob metacharacters in cwd literal', () => {
    const cwd = process.cwd()
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'unloader-'))
    const dir = path.join(tmp, 'Copy (1) [id]')
    try {
      mkdirSync(dir)
      process.chdir(dir)
      const filter = createFilterForId('src/*.ts')!
      assert(filter(path.join(realpathSync(dir), 'src/a.ts')))
    } finally {
      process.chdir(cwd)
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('createFilterForTransform', () => {
  it('returns undefined without filters', () => {
    assert.equal(createFilterForTransform(undefined, undefined), undefined)
    assert.equal(createFilterForTransform(undefined, {}), undefined)
  })

  it('matches code by substring and RegExp', () => {
    const filter = createFilterForTransform(undefined, [
      'import.meta',
      /\bexport\b/,
    ])!
    assert(filter('/a.js', 'console.log(import.meta.url)'))
    assert(filter('/a.js', 'export {}'))
    assert(!filter('/a.js', 'exports.foo = 1'))
  })

  it('requires both id and code filters to match', () => {
    const filter = createFilterForTransform(createIdFilter(/\.js$/), {
      exclude: 'skip-me',
    })!
    assert(filter('/a.js', 'foo'))
    assert(!filter('/a.ts', 'foo'))
    assert(!filter('/a.js', '// skip-me'))
  })
})

describe('normalizeObjectHook', () => {
  const handler = () => {}

  it('matches everything for function hooks and missing filters', () => {
    for (const hook of [handler, { handler }]) {
      const { filter, idFilter } = normalizeObjectHook('transform', hook)
      assert(filter('/a.js', ''))
      assert(idFilter('/a.js'))
    }
    assert(normalizeObjectHook('load', { handler, filter: {} }).filter('/a'))
  })

  it('normalizes object filters', () => {
    const { filter, idFilter } = normalizeObjectHook('transform', {
      handler,
      filter: { id: /\.js$/, code: 'foo' },
    })
    assert(filter('/a.js', 'foo'))
    assert(!filter('/a.js', 'bar'))
    assert(!filter('/a.ts', 'foo'))
    assert(idFilter('/a.js'))
    assert(!idFilter('/a.ts'))
  })
})

describe('composable filters', () => {
  const handler = () => {}

  it('lets the first matching expression decide', () => {
    const { filter } = normalizeObjectHook('load', {
      handler,
      filter: [exclude(id(/\.d\.ts$/)), include(id(/\.ts$/))],
    })
    assert(filter('/a.ts'))
    assert(!filter('/a.d.ts'))
    assert(!filter('/a.js'))
  })

  it('matches everything not excluded with only exclude', () => {
    const { filter } = normalizeObjectHook('load', {
      handler,
      filter: [exclude(id(/node_modules/))],
    })
    assert(filter('/a.ts'))
    assert(!filter('/node_modules/a.ts'))
  })

  it('supports and, or, not and code', () => {
    const { filter, idFilter } = normalizeObjectHook('transform', {
      handler,
      filter: [
        include(
          and(or(id(/\.js$/), id(/\.ts$/)), not(id(/\.d\.ts$/)), code('foo')),
        ),
      ],
    })
    assert(filter('/a.js', 'foo'))
    assert(filter('/a.ts', 'foo'))
    assert(!filter('/a.d.ts', 'foo'))
    assert(!filter('/a.js', 'bar'))
    // code expressions need the code, so the id alone cannot rule a module out
    assert(idFilter('/a.css'))
  })

  it('uses the id part alone as idFilter without code expressions', () => {
    const { idFilter } = normalizeObjectHook('transform', {
      handler,
      filter: [include(id(/\.js$/))],
    })
    assert(idFilter('/a.js'))
    assert(!idFilter('/a.ts'))
  })

  it('treats string ids as globs and normalizes backslashes', () => {
    const { filter } = normalizeObjectHook('load', {
      handler,
      filter: [include(id('**/*.vue')), include(id(/\/src\//))],
    })
    assert(filter('/a/b.vue'))
    assert(filter(String.raw`C:\proj\src\a.ts`))
    assert(!filter('/a/b.ts'))
  })

  it('supports cleanUrl and query', () => {
    const { filter } = normalizeObjectHook('resolveId', {
      handler,
      filter: [
        exclude(query('raw', true)),
        include(and(id(/\.vue$/, { cleanUrl: true }), query('lang', 'ts'))),
        include(query('type', /^style/)),
      ],
    })
    assert(filter('./a.vue?lang=ts'))
    assert(!filter('./a.vue?lang=ts&raw'))
    assert(!filter('./a.vue?lang=js'))
    assert(!filter('./a.js?lang=ts'))
    assert(filter('./a.js?type=style-scoped'))
  })

  it('matches importerId in resolveId', () => {
    const { filter } = normalizeObjectHook('resolveId', {
      handler,
      filter: [include(importerId(/\/src\//))],
    })
    assert(filter('dep', '/project/src/main.js'))
    assert(!filter('dep', '/project/tests/main.js'))
    assert(!filter('dep'))
  })

  it('throws on unsupported expressions', () => {
    assert.throws(
      () =>
        normalizeObjectHook('load', {
          handler,
          filter: [include(importerId(/src/))],
        }),
      /`importerId` filter can only be used with the `resolveId` hook/,
    )
    assert.throws(
      () =>
        normalizeObjectHook('resolveId', {
          handler,
          filter: [include(id('**/*.js'))],
        }),
      /string `id` filter is not supported for the `resolveId` hook/,
    )
    assert.throws(
      () =>
        normalizeObjectHook('transform', {
          handler,
          filter: [include(moduleType('ts'))],
        }),
      /`moduleType` filter expressions are only supported by Rolldown/,
    )
  })
})
