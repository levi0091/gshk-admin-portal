import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// jsdom does no layout, so the overflow itself cannot be observed here. What
// CAN be held is the rule that fixes it: Create Role (and Add/Edit User) wrap
// body + footer in a <form>, and unless that form is a shrinkable flex column
// the modal's height cap never reaches `.modal-body`, which then cannot
// scroll -- the dialog runs off the screen and its Save button with it.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8')

function rule(selector) {
  const at = css.indexOf(`${selector} {`)
  expect(at, `${selector} rule missing from index.css`).toBeGreaterThanOrEqual(0)
  return css.slice(at, css.indexOf('}', at))
}

describe('a modal whose body sits inside a <form> still scrolls', () => {
  it('the form passes the height cap down as a shrinkable flex column', () => {
    const r = rule('.modal > form')
    expect(r).toMatch(/display:\s*flex/)
    expect(r).toMatch(/flex-direction:\s*column/)
    expect(r).toMatch(/min-height:\s*0/)
  })

  it('the modal is capped at the viewport and the body is the part that scrolls', () => {
    expect(rule('.modal')).toMatch(/max-height:\s*calc\(100vh/)
    const body = css.match(/\.modal-body \{ overflow-y: auto;[^}]*\}/)
    expect(body?.[0]).toMatch(/min-height:\s*0/)
  })
})
