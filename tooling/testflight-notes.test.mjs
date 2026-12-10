import assert from 'node:assert/strict'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { describe, it } from 'node:test'

import { MAX_LENGTH, ascToken, formatWhatToTest, whatToTest } from './testflight-notes.mjs'

describe('formatWhatToTest', () => {
  it('uses hand-written notes when there are some', () => {
    assert.equal(formatWhatToTest({ handWritten: 'Quick Note\n- Pin\n\n', subjects: ['x'] }), 'Quick Note\n- Pin')
  })

  it('lists the commits, with upstream merges as one line', () => {
    assert.equal(
      formatWhatToTest({ subjects: ['Quick Note bar', 'Home lists dated tasks'], upstreamMerges: 1 }),
      'Changes since the last build:\n- Quick Note bar\n- Home lists dated tasks\n- The latest changes from upstream ZenNotes'
    )
  })

  it('says so when nothing changed', () => {
    assert.equal(formatWhatToTest({}), 'No app changes since the last build.')
  })

  it('stays within App Store Connect limit', () => {
    const subjects = Array.from({ length: 200 }, (_, n) => `A fairly long change description number ${n}`)
    const text = formatWhatToTest({ subjects })
    assert.ok(text.length <= MAX_LENGTH)
    assert.match(text, /\n- And \d+ more changes$/)
  })
})

describe('whatToTest', () => {
  it('uses the hand-written notes for build 1044', () => {
    assert.match(whatToTest('1044'), /^Quick Note/)
  })

  it('reads this repository for a build with no file', () => {
    assert.match(whatToTest('999999', 'not-a-commit'), /^Changes since the last build:\n- /)
  })
})

describe('ascToken', () => {
  it('makes an ES256 token App Store Connect can verify', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
    const token = ascToken({ keyId: 'KEY', issuerId: 'ISSUER', privateKeyPem: pem, now: 1_000_000_000 })
    const [header, payload, signature] = token.split('.')
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: 'KEY', typ: 'JWT' })
    assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
      iss: 'ISSUER',
      iat: 1_000_000,
      exp: 1_000_900,
      aud: 'appstoreconnect-v1'
    })
    assert.ok(
      verify('sha256', Buffer.from(`${header}.${payload}`), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
    )
  })
})
