#!/usr/bin/env node
// "What to Test" on a TestFlight build, set through the App Store Connect API
// (.github/workflows/testflight.yml and testflight-notes.yml).
//
// A hand-written release-notes/testflight/<build>.txt wins. Without one, the text
// lists the commits on main (first parent) since --since, with upstream ZenNotes
// merges as one line.
//
//   ASC_KEY_ID=... ASC_ISSUER_ID=... ASC_KEY_P8_BASE64=... \
//     node tooling/testflight-notes.mjs --build 1044 [--since <sha>] [--dry-run]
//
// ASC_KEY_PATH may name the .p8 file instead of ASC_KEY_P8_BASE64.
import { execFileSync } from 'node:child_process'
import { createPrivateKey, sign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const BUNDLE_ID = 'com.kirankumarmanku.ZotlyiOS'
export const MAX_LENGTH = 4000 // App Store Connect's limit on What to Test
const API = 'https://api.appstoreconnect.apple.com'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function handWrittenNotesPath(build, dir = root) {
  return path.join(dir, 'release-notes', 'testflight', `${build}.txt`)
}

export function formatWhatToTest({ handWritten = '', subjects = [], upstreamMerges = 0 }) {
  const own = handWritten.trim()
  if (own) return own.slice(0, MAX_LENGTH)
  const items = subjects.map((s) => s.trim()).filter(Boolean)
  if (upstreamMerges > 0) items.push('The latest changes from upstream ZenNotes')
  if (!items.length) return 'No app changes since the last build.'
  let text = 'Changes since the last build:'
  for (let n = 0; n < items.length; n++) {
    const line = `\n- ${items[n]}`
    const rest = `\n- And ${items.length - n} more changes`
    if (text.length + line.length + rest.length > MAX_LENGTH && n < items.length - 1) {
      return text + rest
    }
    text += line
  }
  return text.slice(0, MAX_LENGTH)
}

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function commitExists(sha) {
  try {
    git(['cat-file', '-e', `${sha}^{commit}`])
    return true
  } catch {
    return false
  }
}

export function whatToTest(build, since) {
  const file = handWrittenNotesPath(build)
  const handWritten = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (handWritten.trim()) return formatWhatToTest({ handWritten })
  const range = since && commitExists(since) ? [`${since}..HEAD`] : ['-1', 'HEAD']
  const lines = (args) => git(['log', '--first-parent', ...args, ...range]).split('\n').filter(Boolean)
  return formatWhatToTest({
    subjects: lines(['--no-merges', '--format=%s']),
    upstreamMerges: lines(['--merges', '--format=%h']).length
  })
}

function base64url(value) {
  return Buffer.from(value).toString('base64url')
}

/** The ES256 token App Store Connect takes, good for 15 minutes. */
export function ascToken({ keyId, issuerId, privateKeyPem, now = Date.now() }) {
  const iat = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iss: issuerId, iat, exp: iat + 15 * 60, aud: 'appstoreconnect-v1' }))
  const input = `${header}.${payload}`
  const signature = sign('sha256', Buffer.from(input), {
    key: createPrivateKey(privateKeyPem),
    dsaEncoding: 'ieee-p1363'
  })
  return `${input}.${signature.toString('base64url')}`
}

function readKey(env) {
  if (env.ASC_KEY_P8_BASE64) return Buffer.from(env.ASC_KEY_P8_BASE64, 'base64').toString('utf8')
  if (env.ASC_KEY_PATH) return readFileSync(env.ASC_KEY_PATH, 'utf8')
  throw new Error('Set ASC_KEY_P8_BASE64 or ASC_KEY_PATH')
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function setWhatToTest({ build, text, env = process.env, waitMinutes = 30, log = console.log }) {
  const keyId = env.ASC_KEY_ID
  const issuerId = env.ASC_ISSUER_ID
  if (!keyId || !issuerId) throw new Error('Set ASC_KEY_ID and ASC_ISSUER_ID')
  const privateKeyPem = readKey(env)
  const call = async (method, urlPath, body) => {
    const response = await fetch(API + urlPath, {
      method,
      headers: {
        Authorization: `Bearer ${ascToken({ keyId, issuerId, privateKeyPem })}`,
        'Content-Type': 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined
    })
    const raw = await response.text()
    if (!response.ok) throw new Error(`${method} ${urlPath}: ${response.status} ${raw.slice(0, 500)}`)
    return raw ? JSON.parse(raw) : {}
  }

  const bundleId = env.ASC_BUNDLE_ID || BUNDLE_ID
  const apps = await call('GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`)
  const appId = apps.data?.[0]?.id
  if (!appId) throw new Error(`No App Store Connect app for ${bundleId}`)

  // A build shows up in the API a few minutes after its upload.
  const deadline = Date.now() + waitMinutes * 60_000
  let buildId = null
  for (;;) {
    const builds = await call(
      'GET',
      `/v1/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(String(build))}&limit=1`
    )
    buildId = builds.data?.[0]?.id ?? null
    if (buildId || Date.now() > deadline) break
    log(`Build ${build} is not in App Store Connect yet; checking again in 30 seconds.`)
    await sleep(30_000)
  }
  if (!buildId) throw new Error(`Build ${build} did not show up in App Store Connect within ${waitMinutes} minutes`)

  const localizations = await call('GET', `/v1/builds/${buildId}/betaBuildLocalizations?limit=50`)
  const existing = localizations.data ?? []
  if (existing.length) {
    for (const loc of existing) {
      await call('PATCH', `/v1/betaBuildLocalizations/${loc.id}`, {
        data: { type: 'betaBuildLocalizations', id: loc.id, attributes: { whatsNew: text } }
      })
      log(`Set What to Test on build ${build} (${loc.attributes?.locale ?? 'unknown locale'}).`)
    }
  } else {
    await call('POST', '/v1/betaBuildLocalizations', {
      data: {
        type: 'betaBuildLocalizations',
        attributes: { locale: 'en-US', whatsNew: text },
        relationships: { build: { data: { type: 'builds', id: buildId } } }
      }
    })
    log(`Set What to Test on build ${build} (en-US).`)
  }
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const build = arg('--build')
  if (!build || !/^\d+$/.test(build)) {
    console.error('Usage: node tooling/testflight-notes.mjs --build <number> [--since <sha>] [--dry-run]')
    process.exit(2)
  }
  const text = whatToTest(build, arg('--since'))
  console.log(`What to Test for build ${build}:\n${text}\n`)
  if (!process.argv.includes('--dry-run')) {
    setWhatToTest({ build, text, waitMinutes: Number(arg('--wait') ?? 30) }).catch((error) => {
      console.error(error.message)
      process.exit(1)
    })
  }
}
