import { describe, expect, it } from 'vitest'
import { getNormalPluginName, getProcessPluginName, removePluginVersion } from '../../utils/common'

describe('removePluginVersion', () => {
  it.each([
    ['picgo-plugin-foo', 'picgo-plugin-foo'],
    ['picgo-plugin-foo@1.0.0', 'picgo-plugin-foo'],
    ['picgo-plugin-super-prefix@1.2.2', 'picgo-plugin-super-prefix'],
    ['picgo-plugin-github-plus@latest', 'picgo-plugin-github-plus'],
    ['picgo-plugin-foo.bar@^1.0.0', 'picgo-plugin-foo.bar'],
    ['@scope/picgo-plugin-foo-bar', '@scope/picgo-plugin-foo-bar'],
    ['@scope/picgo-plugin-foo-bar@1.0.0', '@scope/picgo-plugin-foo-bar']
  ])('%s -> %s', (input, expected) => {
    expect(removePluginVersion(input, input.startsWith('@'))).toBe(expected)
  })

  it('detects scoped names without the scope flag', () => {
    expect(removePluginVersion('@scope/picgo-plugin-foo-bar@1.0.0')).toBe('@scope/picgo-plugin-foo-bar')
  })
})

describe('getNormalPluginName', () => {
  it.each([
    ['picgo-plugin-super-prefix@1.2.2', 'picgo-plugin-super-prefix'],
    ['super-prefix@1.2.2', 'picgo-plugin-super-prefix'],
    ['super-prefix', 'picgo-plugin-super-prefix'],
    ['picgo-plugin-github-plus@latest', 'picgo-plugin-github-plus'],
    ['@scope/picgo-plugin-foo-bar@1.0.0', '@scope/picgo-plugin-foo-bar'],
    ['@scope/picgo-plugin-foo-bar', '@scope/picgo-plugin-foo-bar']
  ])('%s -> %s', (input, expected) => {
    expect(getNormalPluginName(input)).toBe(expected)
  })

  it('keeps the version in the install name while stripping it from the package name', () => {
    const fullName = getProcessPluginName('super-prefix@1.2.2')
    expect(fullName).toBe('picgo-plugin-super-prefix@1.2.2')
    expect(getNormalPluginName(fullName)).toBe('picgo-plugin-super-prefix')
  })
})
