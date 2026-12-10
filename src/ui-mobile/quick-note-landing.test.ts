import assert from 'node:assert/strict'
import test from 'node:test'
import { latestQuickNotePath } from './quick-note-landing.ts'

test('the latest Quick note is the most recently changed one in Quick', () => {
  assert.equal(
    latestQuickNotePath([
      { path: 'quick/old.md', folder: 'quick', updatedAt: 1 },
      { path: 'inbox/newer.md', folder: 'inbox', updatedAt: 9 },
      { path: 'quick/new.md', folder: 'quick', updatedAt: 5 }
    ]),
    'quick/new.md'
  )
})

test('no Quick note means none', () => {
  assert.equal(latestQuickNotePath([{ path: 'inbox/a.md', folder: 'inbox', updatedAt: 1 }]), null)
})
