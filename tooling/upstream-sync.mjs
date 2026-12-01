#!/usr/bin/env node
// Helpers for .github/workflows/upstream-sync.yml, which merges the original
// ZenNotes iPhone repository's main into this fork's zotly/s3-sync.
//
//   node tooling/upstream-sync.mjs pbxproj ios/App/App.xcodeproj/project.pbxproj
//     Resolves merge conflicts in the Xcode project that only come from the
//     fork's own signing (team, bundle ids, profiles) beside upstream's version
//     and build numbers: the fork's lines are kept, with upstream's
//     MARKETING_VERSION and CURRENT_PROJECT_VERSION. Exits 1, leaving the file as
//     it was, when a conflict holds any other upstream change.
//
//   node tooling/upstream-sync.mjs core-paths
//     Prints the paths an upstream core adoption changes, one per line. The
//     workflow puts the fork's own copies back and adopts the Zotly core built
//     from the Mac fork instead.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CORE_PATHS = ['vendor/zennotes', 'package.json', 'package-lock.json', 'README.md']

const SETTING = /^\s*([A-Z_]+(?:\[[^\]]*\])?) = (.*);\s*$/
const UPSTREAM_KEYS = new Set(['MARKETING_VERSION', 'CURRENT_PROJECT_VERSION'])
const FORK_KEYS = new Set([
  'DEVELOPMENT_TEAM',
  'PRODUCT_BUNDLE_IDENTIFIER',
  'CODE_SIGN_IDENTITY',
  'CODE_SIGN_STYLE',
  'PROVISIONING_PROFILE_SPECIFIER'
])

const settingKey = (line) => {
  const match = SETTING.exec(line)
  return match ? match[1].replace(/\[.*$/, '') : null
}

/**
 * The project text with each conflict resolved to the fork's side, carrying
 * upstream's version and build numbers. `resolved` is false, and the text is
 * returned unchanged, when there is no conflict or upstream's side of one holds
 * a line that is neither a version, a fork-owned signing setting, nor already
 * on the fork's side.
 */
export function resolvePbxproj(text) {
  const lines = text.split('\n')
  const out = []
  let found = false
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith('<<<<<<< ')) {
      out.push(lines[i])
      continue
    }
    found = true
    const ours = []
    const theirs = []
    let side = ours
    let closed = false
    for (i += 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (line.startsWith('|||||||')) return { text, resolved: false }
      if (line === '=======' && side === ours) {
        side = theirs
        continue
      }
      if (line.startsWith('>>>>>>> ') && side === theirs) {
        closed = true
        break
      }
      side.push(line)
    }
    if (!closed) return { text, resolved: false }
    const upstreamValues = new Map()
    for (const line of theirs) {
      const key = settingKey(line)
      if (key && UPSTREAM_KEYS.has(key)) {
        upstreamValues.set(key, SETTING.exec(line)[2])
        continue
      }
      if (key && FORK_KEYS.has(key)) continue
      if (!ours.includes(line)) return { text, resolved: false }
    }
    for (const line of ours) {
      const key = settingKey(line)
      if (key && upstreamValues.has(key)) {
        out.push(line.replace(/= .*;\s*$/, `= ${upstreamValues.get(key)};`))
      } else {
        out.push(line)
      }
    }
  }
  return { text: out.join('\n'), resolved: found }
}

function main(argv) {
  const [command, file] = argv
  if (command === 'core-paths') {
    console.log(CORE_PATHS.join('\n'))
    return 0
  }
  if (command === 'pbxproj' && file) {
    const result = resolvePbxproj(readFileSync(file, 'utf8'))
    if (!result.resolved) {
      console.error(`Not only versions and signing: ${file}`)
      return 1
    }
    writeFileSync(file, result.text)
    return 0
  }
  console.error('Usage: upstream-sync.mjs pbxproj <file> | core-paths')
  return 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
