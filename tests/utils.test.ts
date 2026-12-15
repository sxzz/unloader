import assert from 'node:assert'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import remapping from '@jridgewell/remapping'
import { normalizePluginHook, type Plugin } from '../src/plugin.ts'
import { attachSourceMap } from '../src/utils/map.ts'
import { pathToUrl, urlToPath } from '../src/utils/url.ts'

const file = path.resolve('/a/b.js')
const fileUrl = pathToFileURL(file).href

describe('urlToPath', () => {
  it('converts file URLs to paths', () => {
    assert.equal(urlToPath(fileUrl), file)
  })

  it('keeps other values as is', () => {
    assert.equal(urlToPath(undefined), undefined)
    assert.equal(urlToPath('node:fs'), 'node:fs')
    assert.equal(urlToPath('bare-pkg'), 'bare-pkg')
    assert.equal(urlToPath(file), file)
  })
})

describe('pathToUrl', () => {
  it('converts paths to file URLs for ESM', () => {
    assert.equal(pathToUrl(false, file), fileUrl)
  })

  it('keeps paths for CJS', () => {
    assert.equal(pathToUrl(true, file), file)
  })

  it('keeps URLs and builtins', () => {
    assert.equal(pathToUrl(false, fileUrl), fileUrl)
    assert.equal(pathToUrl(false, 'node:fs'), 'node:fs')
    const dataUrl = 'data:text/javascript,export default 1'
    assert.equal(pathToUrl(false, dataUrl), dataUrl)
  })
})

describe('attachSourceMap', () => {
  it('appends an inline source map', () => {
    const map = remapping(
      {
        version: 3,
        file: 'a.js',
        sources: ['a.js'],
        names: [],
        mappings: 'AAAA',
        sourcesContent: ['original()'],
      },
      () => null,
    )
    const code = attachSourceMap(map, 'foo()')

    const [source, comment] = code.split('\n//# sourceMappingURL=', 2)
    assert.equal(source, 'foo()')
    const prefix = 'data:application/json;charset=utf-8;base64,'
    assert(comment.startsWith(prefix))
    const decoded = JSON.parse(
      Buffer.from(comment.slice(prefix.length), 'base64').toString(),
    )
    assert.deepEqual(decoded.sources, ['a.js'])
    assert.deepEqual(decoded.sourcesContent, ['original()'])
  })
})

describe('normalizePluginHook', () => {
  const handler = () => {}

  it('returns an empty object for missing hooks', () => {
    assert.deepEqual(normalizePluginHook({ name: 'p' }, 'load'), {})
  })

  it('wraps function hooks', () => {
    const plugin: Plugin = { name: 'p', load: handler }
    assert.deepEqual(normalizePluginHook(plugin, 'load'), { handler })
  })

  it('returns object hooks as is', () => {
    const hook = { handler, filter: { id: /\.js$/ } }
    const plugin: Plugin = { name: 'p', load: hook }
    assert.equal(normalizePluginHook(plugin, 'load'), hook)
  })
})
