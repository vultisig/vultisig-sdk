import { describe, expect, it } from 'vitest'

import { getMldsaLabel } from './mldsaLabel'

describe('getMldsaLabel', () => {
  it('names the level of an ML-DSA-65 key', () => {
    expect(getMldsaLabel('ab'.repeat(1952))).toBe('ML-DSA-65')
  })

  it('names the level of a legacy ML-DSA-44 key', () => {
    expect(getMldsaLabel('ab'.repeat(1312))).toBe('ML-DSA-44')
  })

  it('falls back to plain ML-DSA without a key of known size', () => {
    expect(getMldsaLabel(undefined)).toBe('ML-DSA')
    expect(getMldsaLabel('ab'.repeat(32))).toBe('ML-DSA')
  })
})
