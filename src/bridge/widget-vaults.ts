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
 * Folders picked in the Files app are read too: resolving a folder's
 * bookmark opens it for the session, as the switcher does. A remote
 * workspace has no files here to read.
 */
import { calendarVaultKey, mobileCalendarMeetings } from '@zennotes/portable-vault/calendar-feeds'
import { PortableVault } from '@zennotes/portable-vault/vault'
import type { CalendarMeeting } from '@zennotes/bridge-contract/calendar'
import type { VaultTask } from '@zennotes/bridge-contract/tasks'
import type { NoteMeta } from '@zennotes/bridge-contract/ipc'
import { toIsoDateLocal } from '@zennotes/shared-domain/tasks'
import {
  ICLOUD_VAULT_ROOT_PREFIX,
  VAULT_ROOT_PREFIX,
  activeVaultStateKey,
  isCurrentVaultEntry,
  listSwitchableVaults,
  type MobileVaultEntry
} from './mobile-bridge'
import { icloudStatus } from './icloud'
import { EXTERNAL_VAULT_ROOT_PREFIX, resolveListedExternalVault } from './folder-picker'
import { NativeFs } from './native-fs'
import { seenLine, type WidgetAction } from './widget-calendar'
import { dailyNoteDue, tickNoteBody } from './widget-today'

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
  /** A widget tick was written since the last scan began: the lists below
   *  predate it. */
  stale: boolean
  tasks: readonly VaultTask[]
  notes: readonly NoteMeta[]
  dailyNotes: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined
}

interface SideVault extends SideVaultView {
  vault: PortableVault<NativeFs>
  /** The open vault keeps its entry (and its last scan) so that switching
   *  back to the other one finds it read already; it is not rescanned or
   *  listed as a side while open. */
  active: boolean
  writes: number
  scannedAt: number
  scanning: Promise<void> | null
  initialized: boolean
  meetings: { from: string; at: number; list: CalendarMeeting[] } | null
}

const sides = new Map<string, SideVault>()
let activeToken: string | null = null
let activeName: string | null = null
/** The open vault (activeVaultStateKey) the last listing was made under;
 *  undefined before the first. */
let listedKey: string | null | undefined = undefined
let listedAt = 0
let listing: Promise<void> | null = null

/** A switcher token for a vault this module may read: on-device, iCloud or
 *  a folder picked in the Files app. */
export function isReadableVaultToken(token: string): boolean {
  return (
    token.startsWith(VAULT_ROOT_PREFIX) ||
    token.startsWith(ICLOUD_VAULT_ROOT_PREFIX) ||
    token.startsWith(EXTERNAL_VAULT_ROOT_PREFIX)
  )
}

/** The open vault's switcher token, as of the last listing; null for a
 *  remote workspace. */
export function activeWidgetVaultToken(): string | null {
  return activeToken
}

/** The open vault's name as the Vaults sheet shows it (the same name its
 *  rows carry when another vault is open). */
export function activeWidgetVaultName(): string | null {
  return activeName
}

/** Whether the last listing was made with the vault that is open now: after
 *  a switch, until it is listed again, the open vault's token and the side
 *  list still describe the vault that was open before. */
export function widgetVaultsListed(): boolean {
  return listedKey !== undefined && listedKey === activeVaultStateKey()
}

export function sideWidgetVaults(): SideVaultView[] {
  return [...sides.values()].filter((s) => !s.active)
}

export function isSideWidgetVault(token: string): boolean {
  const side = sides.get(token)
  return side !== undefined && !side.active
}

/** The open vault's token, listed fresh: for a link that must switch. */
export async function currentWidgetVaultToken(): Promise<string | null> {
  await listVaults(true)
  return activeToken
}

/** The vault's files, under the name the switcher opens it by (its
 *  calendar choice is kept under that name). */
async function sideFs(entry: MobileVaultEntry): Promise<{ fs: NativeFs; name: string } | null> {
  if (entry.tier === 'local') return { fs: new NativeFs(entry.name), name: entry.name }
  if (entry.tier === 'external') {
    // Its bookmark opens the folder for this session, as the switcher does.
    const folder = await resolveListedExternalVault(entry.root).catch(() => null)
    return folder ? { fs: new NativeFs(folder.name, folder.url), name: folder.name } : null
  }
  if (entry.tier !== 'icloud') return null
  const status = await icloudStatus().catch(() => null)
  if (!status?.available || !status.rootUrl) return null
  return { fs: new NativeFs(entry.name, `${status.rootUrl}/${encodeURIComponent(entry.name)}`), name: entry.name }
}

async function listVaults(force: boolean): Promise<void> {
  // One listing at a time; one that ends listed under a vault no longer
  // open is redone by the next call (every store change makes one).
  if (listing) return listing
  if (!force && widgetVaultsListed() && Date.now() - listedAt < LIST_MS) return
  listing = (async () => {
    try {
      // A switch that lands while the folders are read leaves the list
      // describing the old vault; read it again then (a few times at most).
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const under = activeVaultStateKey()
        const entries = await listSwitchableVaults()
        const seen = new Set<string>()
        let current: string | null = null
        let currentName: string | null = null
        for (const entry of entries) {
          if (!isReadableVaultToken(entry.root)) continue
          const name = entry.displayName?.trim() || entry.name
          const isCurrent = isCurrentVaultEntry(entry)
          if (isCurrent) {
            current = entry.root
            currentName = name
          }
          seen.add(entry.root)
          const known = sides.get(entry.root)
          if (known) {
            known.name = name
            if (known.active !== isCurrent) {
              // Its last scan predates the time it was open: read it again
              // before trusting it.
              known.active = isCurrent
              known.writes += 1
              known.stale = true
            }
            continue
          }
          const files = await sideFs(entry)
          if (!files) continue
          sides.set(entry.root, {
            token: entry.root,
            name,
            vault: new PortableVault(files.name, files.fs),
            active: isCurrent,
            writes: 0,
            scanned: false,
            stale: false,
            scannedAt: 0,
            scanning: null,
            initialized: false,
            tasks: [],
            notes: [],
            dailyNotes: undefined,
            meetings: null
          })
        }
        // A deleted vault goes; one listed again later starts from a scan.
        for (const token of [...sides.keys()]) if (!seen.has(token)) sides.delete(token)
        if (activeVaultStateKey() !== under) continue
        activeToken = current
        activeName = currentName
        listedKey = under
        listedAt = Date.now()
        break
      }
    } catch (err) {
      console.error('widget vault list failed', err)
    } finally {
      listing = null
    }
  })()
  return listing
}

async function scan(side: SideVault): Promise<void> {
  const writes = side.writes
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
    if (side.writes === writes) side.stale = false
  }
}

/**
 * List the vaults again when due and rescan every side vault whose last
 * scan is older than the interval (all of them with `force`, as on a return
 * to the foreground). Resolves at once; `onChange` runs after each scan.
 */
export function refreshWidgetVaults(force: boolean, onChange: () => void): void {
  const before = `${listedKey}\n${activeToken}`
  void listVaults(force).then(() => {
    // A switch named the open vault again: publish with the new names even
    // if no side vault is due a scan.
    if (`${listedKey}\n${activeToken}` !== before) onChange()
    for (const side of sides.values()) {
      if (side.active || side.scanning) continue
      if (!force && !side.stale && Date.now() - side.scannedAt < RESCAN_MS) continue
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

/** Whether a side vault's task can be ticked from the widget: any inline
 *  task, repeating ones included, as in the open vault; a file task's
 *  state lives in its frontmatter, which only the app writes. */
export function sideTaskTickable(task: Pick<VaultTask, 'kind'>): boolean {
  return task.kind !== 'file'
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
  if (!side || side.active) return 'stale'
  try {
    if (!side.initialized) {
      await side.vault.fs.init()
      side.initialized = true
    }
    const body = await side.vault.fs.readTextOrNull(action.path)
    if (body === null) return 'stale'
    // The due date the row showed when the line carries none, which a
    // repeating task's next occurrence counts from (core does the same).
    const task = side.tasks.find((t) => t.id === action.id)
    const fallbackDue = task
      ? (task.dueInferred ? task.due : dailyNoteDue(task.noteTitle, task.noteFolder, side.dailyNotes)) ?? undefined
      : undefined
    const result = tickNoteBody(
      body,
      { line: action.line, seen: seenLine(action), wanted: action.checked ? action.toggled : action.raw, checked: action.checked },
      { today: toIsoDateLocal(new Date()), ...(fallbackDue ? { fallbackDue } : {}) }
    )
    if (result === 'unchanged' || result === 'stale') return result
    await side.vault.fs.writeText(action.path, result.body)
    side.writes += 1
    side.stale = true
    side.scannedAt = 0
    refreshWidgetVaults(false, onChange)
    return 'applied'
  } catch (err) {
    console.error('widget side vault tick failed', action.vaultKey, err)
    return 'retry'
  }
}
