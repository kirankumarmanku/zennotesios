import assert from 'node:assert/strict'
import test from 'node:test'
import { parseWidgetPinFile, toggledWidgetPin, withWidgetPin } from './widget-pin-file.ts'

test('parseWidgetPinFile keeps string paths and drops the rest', () => {
  assert.deepEqual(parseWidgetPinFile(null), {})
  assert.deepEqual(parseWidgetPinFile('not json'), {})
  assert.deepEqual(parseWidgetPinFile('[1,2]'), {})
  assert.deepEqual(
    parseWidgetPinFile(JSON.stringify({ a: 'inbox/One.md', b: 3, c: '', d: null })),
    { a: 'inbox/One.md' }
  )
})

test('pinning replaces the vault note and leaves other vaults alone', () => {
  let file = withWidgetPin({}, 'v1', 'inbox/One.md')
  file = withWidgetPin(file, 'v2', 'inbox/Other.md')
  file = toggledWidgetPin(file, 'v1', 'inbox/Two.md')
  assert.deepEqual(file, { v1: 'inbox/Two.md', v2: 'inbox/Other.md' })
})

test('pinning the note already on the widget takes it off', () => {
  const file = toggledWidgetPin({ v1: 'inbox/One.md', v2: 'x.md' }, 'v1', 'inbox/One.md')
  assert.deepEqual(file, { v2: 'x.md' })
})

test('clearing a vault with no pin returns an equal file', () => {
  assert.deepEqual(withWidgetPin({ v2: 'x.md' }, 'v1', null), { v2: 'x.md' })
})
