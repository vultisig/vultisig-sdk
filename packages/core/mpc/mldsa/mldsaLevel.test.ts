import { describe, expect, it } from 'vitest'

import { getMldsaLevelForPublicKey, getMldsaLevelForPublicKeyHex, mldsaKeygenLevel } from './mldsaLevel'

describe('mldsaLevel', () => {
  it('generates new keys at ML-DSA-65', () => {
    expect(mldsaKeygenLevel).toBe(65)
  })

  it.each([
    [1312, 44],
    [1952, 65],
    [2592, 87],
  ])('maps a %i-byte public key to ML-DSA-%i', (size, level) => {
    expect(getMldsaLevelForPublicKey(new Uint8Array(size))).toBe(level)
    expect(getMldsaLevelForPublicKeyHex('ab'.repeat(size))).toBe(level)
  })

  it.each([0, 32, 33, 1311, 1953])('rejects a %i-byte public key', size => {
    expect(getMldsaLevelForPublicKey(new Uint8Array(size))).toBeUndefined()
    expect(getMldsaLevelForPublicKeyHex('ab'.repeat(size))).toBeUndefined()
  })

  it('rejects hex with an odd number of digits', () => {
    expect(getMldsaLevelForPublicKeyHex(`${'ab'.repeat(1952)}a`)).toBeUndefined()
  })
})
