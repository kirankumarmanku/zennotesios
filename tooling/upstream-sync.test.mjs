import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePbxproj } from './upstream-sync.mjs'

const hunk = (ours, theirs) =>
  ['\t\t\tbuildSettings = {', '<<<<<<< HEAD', ...ours, '=======', ...theirs, '>>>>>>> upstream/main', '\t\t\t};', ''].join('\n')

test("keeps the fork's signing and takes upstream's version and build", () => {
  const text = hunk(
    [
      '\t\t\t\tCODE_SIGN_IDENTITY = "Apple Distribution";',
      '\t\t\t\tCODE_SIGN_STYLE = Manual;',
      '\t\t\t\tCURRENT_PROJECT_VERSION = 66;',
      '\t\t\t\tDEVELOPMENT_TEAM = T2LFY8272H;',
      '\t\t\t\tMARKETING_VERSION = 1.44.0;',
      '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.kirankumarmanku.ZotlyiOS;'
    ],
    [
      '\t\t\t\tCODE_SIGN_STYLE = Automatic;',
      '\t\t\t\tCURRENT_PROJECT_VERSION = 68;',
      '\t\t\t\tDEVELOPMENT_TEAM = WYY7PK57DM;',
      '\t\t\t\tMARKETING_VERSION = 1.45.0;',
      '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = md.zennotes;'
    ]
  )
  const result = resolvePbxproj(text)
  assert.equal(result.resolved, true)
  assert.match(result.text, /CURRENT_PROJECT_VERSION = 68;/)
  assert.match(result.text, /MARKETING_VERSION = 1\.45\.0;/)
  assert.match(result.text, /DEVELOPMENT_TEAM = T2LFY8272H;/)
  assert.match(result.text, /PRODUCT_BUNDLE_IDENTIFIER = com\.kirankumarmanku\.ZotlyiOS;/)
  assert.match(result.text, /CODE_SIGN_STYLE = Manual;/)
  assert.doesNotMatch(result.text, /<<<<<<<|=======|>>>>>>>|WYY7PK57DM|md\.zennotes/)
})

test('leaves a conflict with any other upstream change alone', () => {
  const text = hunk(
    ['\t\t\t\tMARKETING_VERSION = 1.44.0;'],
    ['\t\t\t\tMARKETING_VERSION = 1.45.0;', '\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 16.0;']
  )
  assert.deepEqual(resolvePbxproj(text), { text, resolved: false })
  assert.equal(resolvePbxproj('// !$*UTF8*$!\n').resolved, false)
})
