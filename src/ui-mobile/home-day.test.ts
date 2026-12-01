import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const css = readFileSync(new URL('./mobile.css', import.meta.url), 'utf8')
const gestures = readFileSync(new URL('./note-row-gestures.ts', import.meta.url), 'utf8')
const readOpen = readFileSync(new URL('./read-open.ts', import.meta.url), 'utf8')
// The installed core (vendor/zennotes), read by feature rather than by release hash, so a newer
// Zotly core build adopted by the upstream sync still passes.
const coreFile = (path: string): string =>
  readFileSync(new URL(`../../node_modules/@zennotes/app-core/dist/${path}`, import.meta.url), 'utf8')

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

  it("lets the keyboard come up for Home's Write today's note", () => {
    const opens = readOpen.slice(readOpen.indexOf('function opensToRead'), readOpen.indexOf('/** A tap on a menu row'))
    assert.match(readOpen, /const WRITE_HERE_BUTTONS = '\[data-home-day-start\]'/)
    // Before the Home row rule, which would hold the keyboard down.
    const writeHere = opens.indexOf('if (target.closest(WRITE_HERE_BUTTONS)) return false')
    assert.ok(writeHere >= 0 && writeHere < opens.indexOf('target.closest(READ_ROWS)'))
  })

  it("keeps today's note card inside the half of the screen the keyboard leaves", () => {
    assert.match(css, /\[data-home-day-note\] \.zn-inline-note \{[^}]*max-height: min\(42vh, 20rem\)/)
    // The Calendar day card's keyboard row stacks above the sheet and the card.
    assert.match(css, /\.zn-mobile:has\(\[data-calendar-day-card\]\) \.zn-editor-toolbar \{[^}]*z-index: 86/)
  })

  it("vendors a core that writes today's note on Home and a day's note in the Calendar", () => {
    assert.match(coreFile('components/HomeView.js'), /data-home-day-note/)
    assert.match(coreFile('components/CalendarDayCard.js'), /data-calendar-day-card/)
  })
})
