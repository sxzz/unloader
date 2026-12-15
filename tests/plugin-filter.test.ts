import assert from 'node:assert'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import {
  createFilterForId,
  createFilterForTransform,
} from '../src/plugin-filter.ts'

// String globs are turned into backslash patterns on Windows, which picomatch
// cannot match. Skip until that is fixed.
const skipGlob = process.platform === 'win32'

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

  it('resolves relative globs against cwd', { skip: skipGlob }, () => {
    const filter = createFilterForId('src/**/*.ts')!
    assert(filter(path.resolve('src/a/b.ts')))
    assert(!filter(path.resolve('tests/a/b.ts')))
    assert(!filter(path.resolve('src/a/b.js')))
  })

  it('keeps absolute and ** globs as is', { skip: skipGlob }, () => {
    const absolute = createFilterForId(path.resolve('/root/*.ts'))!
    assert(absolute(path.resolve('/root/a.ts')))
    assert(!absolute(path.resolve('/other/a.ts')))

    const anywhere = createFilterForId('**/*.ts')!
    assert(anywhere(path.resolve('/any/where/a.ts')))
  })

  it('matches dotfiles with globs', { skip: skipGlob }, () => {
    const filter = createFilterForId('**/*.ts')!
    assert(filter(path.resolve('/a/.hidden/b.ts')))
  })
})

describe('createFilterForTransform', () => {
  it('returns undefined without filters', () => {
    assert.equal(createFilterForTransform(undefined, undefined), undefined)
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
    const filter = createFilterForTransform(/\.js$/, { exclude: 'skip-me' })!
    assert(filter('/a.js', 'foo'))
    assert(!filter('/a.ts', 'foo'))
    assert(!filter('/a.js', '// skip-me'))
  })
})
