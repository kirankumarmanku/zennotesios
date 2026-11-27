import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const css = readFileSync(new URL('./mobile.css', import.meta.url), 'utf8')
const gestures = readFileSync(new URL('./note-row-gestures.ts', import.meta.url), 'utf8')
const core = JSON.parse(readFileSync(new URL('../../vendor/zennotes/manifest.json', import.meta.url), 'utf8')) as unknown

describe('Home opens on the day on a phone too', () => {
  it("no longer hides core's Tasks, Today or Meetings sections", () => {
    assert.doesNotMatch(css, /data-home-section='today'\][^{]*\{\s*display: none/)
    assert.doesNotMatch(css, /data-home-section='(tasks|day-note|meetings)'\][^{]*\{\s*display: none/)
    assert.doesNotMatch(css, /section\.mb-9 ~ section:not\(\[data-home-section\]\)/)
  })

  it('gives a task tick and a meeting row a thumb-sized target', () => {
    assert.match(css, /\[data-home-section='tasks'\] li > button:first-child::before \{[^}]*inset: -0\.75rem/)
    assert.match(css, /\[data-home-section='meetings'\] li > button \{[^}]*min-height: 44px/)
  })

  it('never takes a day row with no note yet for a recent note', () => {
    const resolver = gestures.slice(gestures.indexOf('function homeRecentPath'), gestures.indexOf('const KINDS'))
    const stamped = resolver.indexOf('row.dataset.homeNotePath')
    const kind = resolver.indexOf('row.dataset.homeKind !== undefined) return null')
    const guess = resolver.indexOf('getShellSnapshot()')
    assert.ok(stamped >= 0 && kind > stamped && guess > kind)
  })

  it('vendors a core with the day on Home', () => {
    assert.match(JSON.stringify(core), /2\.93\.0-core\.h4d10323ecda30a7f/)
  })
})
