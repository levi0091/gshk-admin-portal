import { describe, it, expect } from 'vitest'
import { lockIfMasked, MASKED_HINT, CONTACT_KEYS } from './maskContact.js'

describe('lockIfMasked (Mask Contact, migration 069)', () => {
  it('locks every contact field for a masked user, with the reason', () => {
    for (const key of CONTACT_KEYS) {
      expect(lockIfMasked({ key, label: key }, true)).toEqual(
        { key, label: key, locked: MASKED_HINT })
    }
  })

  it('leaves other fields, and every field of an unmasked user, alone', () => {
    const name = { key: 'full_name', label: 'Full name' }
    expect(lockIfMasked(name, true)).toBe(name)
    const email = { key: 'email', label: 'Email' }
    expect(lockIfMasked(email, false)).toBe(email)
    expect(lockIfMasked(email, undefined)).toBe(email)
  })

  it('never mutates the shared descriptor', () => {
    const email = { key: 'email', label: 'Email' }
    lockIfMasked(email, true)
    expect(email).not.toHaveProperty('locked')
  })
})
