import assert from 'node:assert'
import { createRequire } from 'node:module'
import { it } from 'node:test'
import * as pluginutils from '@rolldown/pluginutils'
import type * as Filter from '../src/filter.ts'
import type * as Unloader from '../src/index.ts'

const require = createRequire(import.meta.url)

// These tests run against the built package. `dist` doesn't exist yet when CI
// type checks, so load it through a variable path and take the types from src.
function requireDist<T>(file: string): T {
  return require(`../dist/${file}`)
}
const { register } = requireDist<typeof Unloader>('index.mjs')

it('register', () => {
  const unregister = register()

  const { stack } = require('./prefix_trace')
  assert(stack.includes('trace.js:1:22'))

  const virtualMod = require('virtual-mod')
  assert(!!virtualMod)

  unregister()
})

it('unregistered', () => {
  clearRequireCache()
  assert.throws(() => require('./prefix_trace'))
})

function clearRequireCache() {
  for (const key of Object.keys(require.cache)) {
    delete require.cache[key]
  }
}

it('throws on async hook', () => {
  assert.throws(
    () =>
      register({
        plugins: [
          {
            name: 'async-plugin',
            async buildStart() {},
          },
        ],
      }),
    /unloader only supports synchronous hooks/,
  )
})

it('resolve inline config', () => {
  let flag = false
  const unregister = register({
    plugins: [
      {
        name: 'inline-plugin',
        buildStart() {
          flag = true
        },
      },
    ],
  })

  assert(flag)

  unregister()
})

it('re-exports filter builders', () => {
  const filter = requireDist<typeof Filter>('filter.mjs')
  for (const name of ['and', 'code', 'exclude', 'id', 'include', 'query']) {
    assert.equal(
      filter[name as keyof typeof Filter],
      pluginutils[name as keyof typeof pluginutils],
    )
  }
})
