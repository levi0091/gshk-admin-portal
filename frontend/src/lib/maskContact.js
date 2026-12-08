/**
 * Mask Contact (migration 069, Levi 2026-12-08).
 *
 * The API already masks every email and phone number on /companies and
 * /persons for a masked user, so the real value never reaches this browser.
 * What is left for the screen is the EDITOR: a box holding `tXXXX@gmail.com`
 * invites a masked user to type over an address they cannot see. Those boxes
 * are therefore locked, with the reason beside them. (The API also drops a
 * masked value sent back, so a lock that is bypassed still cannot corrupt
 * the record.)
 *
 * Case workflows are not masked: Client Verification must show the real
 * recipients so the operator can check who a letter is going to.
 */
export const CONTACT_KEYS = new Set(['email', 'phone', 'company_phone'])

export const MASKED_HINT =
  'Masked for your account. Ask a Super Admin to change this, or to unmask you.'

/** The field descriptor as a masked user's editor should render it. */
export function lockIfMasked(field, maskContact) {
  return maskContact && CONTACT_KEYS.has(field.key)
    ? { ...field, locked: MASKED_HINT }
    : field
}
