import { nodeLib } from 'tsdown-preset-sxzz'

export default nodeLib({
  entry: ['./src/{index,register,filter}.ts'],
  inlineDeps: ['@antfu/utils'],
})
