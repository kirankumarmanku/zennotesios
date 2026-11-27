/**
 * The vaults the Today widget reads besides the open one (widgets.ts,
 * ios/App/ZenWidgets/TasksWidget.swift): every other on-device and iCloud
 * vault, so the widget lists open tasks from all of them, as the original
 * Jotly widget listed every profile's.
 *
 * Each is a side PortableVault over its own NativeFs, read without being
 * opened: open() lays the vault out, settles a seeded inbox and sweeps
 * stray files, none of which a vault the user is not in should have done to
 * it. Reads go through listNotes / scanTasks / getVaultSettings (the vault's
 * own scan cache keeps rescans cheap); the one write is a widget tick, made
 * straight to the file so the open vault's change events never fire for a
 * note that is not in it.
 *
 * Folders picked in the Files app (external tier) are left out: their
 * access lasts only while their bookmark is open, which belongs to the
 * vault switcher. A remote workspace has no files here to read.
 */
import { calendarVaultKey, mobileCalendarMeetings } from '@zennotes/portable-vault/calendar-feeds'
import { PortableVault } from '@zennotes/portable-vault/vault'
import type { CalendarMeeting } from '@zennotes/bridge-contract/calendar'
import type { VaultTask } from '@zennotes/bridge-contract/tasks'
import type { NoteMeta } from '@zennotes/bridge-contract/ipc'
import { repeatRuleOfLine } from '@zennotes/shared-domain/task-recurrence'
import {
  ICLOUD_VAULT_ROOT_PREFIX,
  VAULT_ROOT_PREFIX,
  isCurrentVaultEntry,
  listSwitchableVaults,
  type MobileVaultEntry
} from './mobile-bridge'
import { icloudStatus } from './icloud'
import { NativeFs } from './native-fs'
import { seenLine, type WidgetAction } from './widget-calendar'
import { locateTick } from './widget-today'

/** A side vault is read again at most this often while the app is open. */
const RESCAN_MS = 3 * 60_000
/** The vault list itself (folders come and go rarely). */
const LIST_MS = 60_000
/** Calendar reads, per vault and window. */
const MEETINGS_MS = 5 * 60_000

export interface SideVaultView {
  token: string
  name: string
  /** False until the first scan has finished (or failed). */
  scanned: boolean
  tasks: readonly VaultTask[]
  notes: readonly NoteMeta[]
  dailyNotes: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined
}

interface SideVault extends SideVaultView {
  vault: PortableVault<NativeFs>
  scannedAt: number
  scanning: Promise<void> | null
  initialized: boolean
  meetings: { from: string; at: number; list: CalendarMeeting[] } | null
}

const sides = new Map<string, SideVault>()
let activeToken: string | null = null
let listedAt = 0
let listing: Promise<void> | null = null

/** A switcher token for a vault this module may read: on-device or iCloud. */
export function isReadableVaultToken(token: string): boolean {
  return token.startsWith(VAULT_ROOT_PREFIX) || token.startsWith(ICLOUD_VAULT_ROOT_PREFIX)
}

/** The open vault's switcher token, as of the last listing; null for a
 *  remote workspace or a Files-app folder. */
export function activeWidgetVaultToken(): string | null {
  return activeToken
}

export function sideWidgetVaults(): SideVaultView[] {
  return [...sides.values()]
}

export function isSideWidgetVault(token: string): boolean {
  return sides.has(token)
}

/** The open vault's token, listed fresh: for a link that must switch. */
export async function currentWidgetVaultToken(): Promise<string | null> {
  await listVaults(true)
  return activeToken
}

async function sideFs(entry: MobileVaultEntry): Promise<NativeFs | null> {
  if (entry.tier === 'local') return new NativeFs(entry.name)
  if (entry.tier !== 'icloud') return null
  const status = await icloudStatus().catch(() => null)
  if (!status?.available || !status.rootUrl) return null
  return new NativeFs(entry.name, `${status.rootUrl}/${encodeURIComponent(entry.name)}`)
}

async function listVaults(force: boolean): Promise<void> {
  if (listing) return listing
  if (!force && Date.now() - listedAt < LIST_MS) return
  listing = (async () => {
    try {
      const entries = await listSwitchableVaults()
      const seen = new Set<string>()
      let current: string | null = null
      for (const entry of entries) {
        if (!isReadableVaultToken(entry.root)) continue
        if (isCurrentVaultEntry(entry)) {
          current = entry.root
          continue
        }
        seen.add(entry.root)
        const name = entry.displayName?.trim() || entry.name
        const known = sides.get(entry.root)
        if (known) {
          known.name = name
          continue
        }
        const fs = await sideFs(entry)
        if (!fs) continue
        sides.set(entry.root, {
          token: entry.root,
          name,
          vault: new PortableVault(entry.name, fs),
          scanned: false,
          scannedAt: 0,
          scanning: null,
          initialized: false,
          tasks: [],
          notes: [],
          dailyNotes: undefined,
          meetings: null
        })
      }
      activeToken = current
      // The vault just opened, or one deleted: its side copy goes. Opened
      // again later as a side vault, it starts from a fresh scan.
      for (const token of [...sides.keys()]) if (!seen.has(token)) sides.delete(token)
      listedAt = Date.now()
    } catch (err) {
      console.error('widget vault list failed', err)
    } finally {
      listing = null
    }
  })()
  return listing
}

async function scan(side: SideVault): Promise<void> {
  try {
    if (!side.initialized) {
      await side.vault.fs.init()
      side.initialized = true
    }
    const [notes, tasks, settings] = await Promise.all([
      side.vault.listNotes(),
      side.vault.scanTasks(),
      side.vault.getVaultSettings().catch(() => null)
    ])
    side.notes = notes
    side.tasks = tasks
    side.dailyNotes = settings?.dailyNotes
  } catch (err) {
    console.error('widget side vault scan failed', side.token, err)
  } finally {
    side.scanned = true
    side.scannedAt = Date.now()
  }
}

/**
 * List the vaults again when due and rescan every side vault whose last
 * scan is older than the interval (all of them with `force`, as on a return
 * to the foreground). Resolves at once; `onChange` runs after each scan.
 */
export function refreshWidgetVaults(force: boolean, onChange: () => void): void {
  void listVaults(force).then(() => {
    for (const side of sides.values()) {
      if (side.scanning) continue
      if (!force && Date.now() - side.scannedAt < RESCAN_MS) continue
      side.scanning = scan(side).finally(() => {
        side.scanning = null
        if (sides.get(side.token) === side) onChange()
      })
    }
  })
}

/** A side vault's meetings in the window, read at most every few minutes. */
export async function sideVaultMeetings(token: string, fromIso: string, toIso: string): Promise<CalendarMeeting[]> {
  const side = sides.get(token)
  if (!side) return []
  const cached = side.meetings
  if (cached && cached.from === fromIso && Date.now() - cached.at < MEETINGS_MS) return cached.list
  try {
    const ref = { key: await calendarVaultKey(`local:${side.vault.fs.syncKey}`), name: side.vault.name }
    const result = await mobileCalendarMeetings(fromIso, toIso, ref)
    side.meetings = { from: fromIso, at: Date.now(), list: result.meetings }
    return result.meetings
  } catch (err) {
    console.error('widget side vault calendar failed', token, err)
    return cached?.list ?? []
  }
}

/** Whether a side vault's task can be ticked from the widget: an inline
 *  task without a repeat rule (core's toggle writes the next occurrence of
 *  a repeating one, which only the open vault's writer does). */
export function sideTaskTickable(task: Pick<VaultTask, 'kind' | 'rawText'>): boolean {
  return task.kind !== 'file' && !repeatRuleOfLine(task.rawText)
}

export type SideTickResult = 'applied' | 'unchanged' | 'stale' | 'retry'

/**
 * Apply a widget tick to a side vault's note: the line the widget showed is
 * replaced by the one it asked for, found where it was or, when lines above
 * it moved, as the one line in the note that reads the same. Anything else
 * is left alone, as core's own toggle does.
 */
export async function applySideTick(action: WidgetAction, onChange: () => void): Promise<SideTickResult> {
  const side = sides.get(action.vaultKey)
  if (!side) return 'stale'
  try {
    if (!side.initialized) {
      await side.vault.fs.init()
      side.initialized = true
    }
    const body = await side.vault.fs.readTextOrNull(action.path)
    if (body === null) return 'stale'
    const lines = body.split('\n')
    const seen = seenLine(action)
    const wanted = action.checked ? action.toggled : action.raw
    const found = locateTick(lines, action.line, seen, wanted)
    if (found === 'unchanged' || found === 'stale') return found
    const cr = lines[found.index]!.endsWith('\r') ? '\r' : ''
    lines[found.index] = wanted + cr
    await side.vault.fs.writeText(action.path, lines.join('\n'))
    side.scannedAt = 0
    refreshWidgetVaults(false, onChange)
    return 'applied'
  } catch (err) {
    console.error('widget side vault tick failed', action.vaultKey, err)
    return 'retry'
  }
}
