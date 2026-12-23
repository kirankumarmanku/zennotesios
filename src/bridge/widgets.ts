/**
 * Widget publisher: keeps the App Group snapshot the WidgetKit extension
 * renders (widget-snapshot.ts is the contract) in step with the store.
 *
 * Sources of change are the note index (every rescan and vault mutation
 * replaces `notes`), the shared task cache, the drawer's pins, the note
 * pinned to the Pinned Note widget, the active vault, and the theme. Each
 * publish is a WidgetKit reload, so the first change after a quiet spell goes out almost at once and edits that keep
 * landing (every autosave bumps a note's updatedAt) are coalesced to one
 * publish per interval; backgrounding flushes whatever is pending so the
 * Home Screen is current the moment the user leaves.
 *
 * Task freshness is this module's job too: app-core rescans a note's tasks
 * on change only while a tasks surface is on screen (store.ts,
 * `tasksSurfaceVisible`), which on the phone is rarely the case while
 * editing. Notes whose updatedAt moved get a per-note rescan; a vault switch
 * (or a big batch, e.g. iCloud landing many files) gets one full scan.
 *
 * The Calendar widget's checkbox taps come back through here too: the
 * native side logs each one (widget-calendar.ts), this applies the log at
 * launch and on every return to the foreground, and the next snapshot's
 * `actionsAck` tells the widget which taps it may forget. The Today widget
 * logs its ticks the same way, against whichever vault the task is in: the
 * open one goes through core, another vault on the phone through
 * widget-vaults.ts.
 *
 * The Today widget's block (widget-today.ts) lists open tasks from every
 * vault on the phone, so other vaults are read too (widget-vaults.ts),
 * again every few minutes while the app is open and on every return to it.
 */
import { App as CapApp } from '@capacitor/app'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import type { CalendarMeeting } from '@zennotes/bridge-contract/calendar'
import { getShellSnapshot, subscribeShell, type ShellSnapshot } from '@zennotes/app-core/shell'
import { getTasksSnapshot, subscribeTasks, refreshTasks, getTodayTasks, setTaskChecked, type TasksSnapshot } from '@zennotes/app-core/tasks'
import { getCalendarWidgetData } from '@zennotes/app-core/calendar'
import { subscribeSettings } from '@zennotes/app-core/settings'
import { toIsoDateLocal } from '@zennotes/shared-domain/tasks'
import { toggleTaskAtIndex } from '@zennotes/shared-domain/tasklists'
import { activeVaultNativeRoot, activeVaultStateKey, isMobileNoteIndexReady } from './mobile-bridge'
import { getPinnedNotes, subscribePins } from '../ui-mobile/pins'
import { getWidgetNote, subscribeWidgetNote } from '../ui-mobile/widget-pin'
import {
  WIDGET_SNAPSHOT_VERSION,
  notePreview,
  selectWidgetNotes,
  selectWidgetTasks,
  themeFromTokens,
  type WidgetPinnedNote,
  type WidgetSnapshot,
  type WidgetTheme
} from './widget-snapshot'
import { parseWidgetActions, seenLine, type WidgetCalendar } from './widget-calendar'
import {
  capTodayTasks,
  composeToday,
  parseTaskLedger,
  todayRowsForVault,
  withoutUndated,
  type TaskLedgerEntry,
  type TodayMeetingSource,
  type TodayVaultPart,
  type WidgetToday
} from './widget-today'
import {
  activeWidgetVaultName,
  activeWidgetVaultToken,
  applySideTick,
  currentWidgetVaultToken,
  isSideWidgetVault,
  refreshWidgetVaults,
  sideTaskTickable,
  sideVaultMeetings,
  sideWidgetVaults,
  widgetVaultsListed
} from './widget-vaults'

interface ZenWidgetsPlugin {
  update(options: { snapshot: string }): Promise<void>
  clear(): Promise<void>
  /** The newest `zennotes://` link that launched or woke this process, once
   *  (deep-links.ts). Null when the app was opened normally. */
  consumeLaunchLink(): Promise<{ url: string | null }>
  /** The Calendar widget's logged checkbox taps, oldest first. Reading
   *  leaves them in place; a snapshot whose `calendar.actionsAck` covers a
   *  tap is what clears it. */
  readActions(): Promise<{ actions: unknown }>
}

export const ZenWidgets = registerPlugin<ZenWidgetsPlugin>('ZenWidgets')

const PUBLISH_DEBOUNCE_MS = 400
const PUBLISH_MIN_INTERVAL_MS = 8000
/** Past this many changed notes one full scan beats per-note rescans. */
const RESCAN_BATCH_LIMIT = 8

type StoreState = ShellSnapshot

let timer = 0
let lastPublishedAt = 0
let lastPayload = ''
let taskVaultKey: string | null = null
let tasksSettled = false
let knownUpdatedAt = new Map<string, number>()
let inFlight: Promise<void> | null = null
let publishAgain = false
let actionsAck = 0
let actionsWanted = true
let applyingActions = false
let actionsRetryTimer = 0
let actionsRetries = 0
/** A tap that cannot be applied yet (its note open with a buffer the
 *  foreground resync has yet to reload, a write that failed) is tried again
 *  after this, a few times, then on the next return to the foreground. */
const ACTIONS_RETRY_MS = 4000
const ACTIONS_MAX_RETRIES = 5

function themeMode(): WidgetTheme['mode'] {
  return document.documentElement.dataset.themeMode === 'light' ? 'light' : 'dark'
}

/** The Calendar widget's block; null when core could not build it (a note
 *  read failed mid-switch), which the widget shows as "open the app". */
async function buildCalendar(state: StoreState, now: Date): Promise<WidgetCalendar | null> {
  const vaultKey = state.vault?.root
  if (!vaultKey) return null
  // Taken before the data is read: a tap applied while it is being built
  // must not be acked by a snapshot that predates it, or the widget would
  // forget the tap and draw the box empty again.
  const ack = actionsAck
  try {
    return {
      ...(await getCalendarWidgetData(now)),
      vaultKey,
      vaultRoot: Capacitor.getPlatform() === 'android' ? activeVaultNativeRoot() : null,
      actionsAck: ack
    }
  } catch (err) {
    console.error('calendar widget data failed', err)
    return null
  }
}

/** The last preview cut, so a publish that only moved a task or the theme
 *  does not read the pinned note again. Keyed by vault, path and the note's
 *  updatedAt, which every save moves. */
let pinnedCache: { key: string; note: WidgetPinnedNote } | null = null

/** The Pinned Note widget's note (ui-mobile/widget-pin.ts), read from the
 *  vault; null when none is pinned, the note is gone or sits in Trash or
 *  Archive, or the read fails (the widget then shows its empty state). */
async function buildPinnedNote(state: StoreState): Promise<WidgetPinnedNote | null> {
  const path = getWidgetNote(activeVaultStateKey())
  if (!path) return null
  const meta = state.notes.find((n) => n.path === path)
  if (!meta || meta.folder === 'trash' || meta.folder === 'archive') return null
  const key = `${state.vault?.root ?? ''}\n${path}\n${meta.updatedAt}`
  if (pinnedCache?.key === key) return { ...pinnedCache.note, title: meta.title.trim() || 'Untitled' }
  try {
    const content = await window.zen.readNote(path)
    const title = meta.title.trim() || 'Untitled'
    const note: WidgetPinnedNote = {
      path,
      title,
      folder: meta.folder,
      updatedAt: meta.updatedAt,
      preview: notePreview(content.body, title)
    }
    pinnedCache = { key, note }
    return note
  } catch (err) {
    console.error('pinned note widget read failed', err)
    return null
  }
}

// ---------------------------------------------------------------------------
// Today widget
// ---------------------------------------------------------------------------

/** First sightings of each vault's tasks (widget-today.ts), kept in
 *  Preferences like the widget pin: the creation order must outlive the app. */
const LEDGER_KEY = 'zn-mobile-widget-task-seen-v1'
const LEDGER_SAVE_MS = 3000
const SIDE_RESCAN_TICK_MS = 3 * 60_000
const ACTIVE_MEETINGS_MS = 5 * 60_000
const VAULT_SETTINGS_MS = 60_000

let ledger: Record<string, TaskLedgerEntry> = {}
let ledgerLoad: Promise<void> | null = null
let ledgerSaveTimer = 0

function loadLedger(): Promise<void> {
  ledgerLoad ??= Preferences.get({ key: LEDGER_KEY })
    .then(({ value }) => {
      // Anything recorded while the read was in flight is newer.
      ledger = { ...parseTaskLedger(value), ...ledger }
    })
    .catch(() => {})
  return ledgerLoad
}

function saveLedgerSoon(): void {
  window.clearTimeout(ledgerSaveTimer)
  ledgerSaveTimer = window.setTimeout(() => {
    void Preferences.set({ key: LEDGER_KEY, value: JSON.stringify(ledger) }).catch(() => {})
  }, LEDGER_SAVE_MS)
}

let activeMeetings: { root: string; from: string; at: number; list: CalendarMeeting[] } | null = null

async function openVaultMeetings(root: string, fromIso: string, toIso: string): Promise<CalendarMeeting[]> {
  const cached = activeMeetings
  if (cached && cached.root === root && cached.from === fromIso && Date.now() - cached.at < ACTIVE_MEETINGS_MS) {
    return cached.list
  }
  try {
    const result = await window.zen.calendarMeetings?.(fromIso, toIso)
    const list = result?.meetings ?? []
    activeMeetings = { root, from: fromIso, at: Date.now(), list }
    return list
  } catch (err) {
    console.error('today widget calendar failed', err)
    return cached?.root === root ? cached.list : []
  }
}

let activeDailyNotes: { root: string; at: number; value: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined } | null = null

async function openVaultDailyNotes(root: string): Promise<{ enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined> {
  if (activeDailyNotes?.root === root && Date.now() - activeDailyNotes.at < VAULT_SETTINGS_MS) return activeDailyNotes.value
  try {
    const value = (await window.zen.getVaultSettings()).dailyNotes
    activeDailyNotes = { root, at: Date.now(), value }
    return value
  } catch {
    return activeDailyNotes?.root === root ? activeDailyNotes.value : undefined
  }
}

/** The open vault the side list was last built around. Reading the other
 *  vaults waits until one is open and indexed: before that the open vault
 *  cannot be told apart from the rest, and would be read twice over. */
let sidesRoot: string | null = null

function refreshSides(force: boolean): void {
  const s = getShellSnapshot()
  if (!s.vault || !s.workspaceRestored || !isMobileNoteIndexReady()) return
  if (s.vault.root !== sidesRoot) {
    // The vault that was open joins the others, the one opened leaves them.
    sidesRoot = s.vault.root
    force = true
  }
  refreshWidgetVaults(force, schedule)
}

function tickedLine(rawText: string): string {
  return toggleTaskAtIndex(rawText, 0, true)
}

/**
 * Each vault's last good share of the Today block, by token, with the tick
 * ack it was read at. A vault whose list is being read again (the open one
 * right after a switch, until core's scan lands; the one just left, until
 * its side read does) keeps showing this, so a switch leaves the widget as
 * it was instead of dropping or doubling a vault's tasks.
 */
interface CachedPart extends TodayVaultPart {
  ack: number
}
const todayParts = new Map<string, CachedPart>()

/** The shares outlive the app too, so a cold start shows every vault at
 *  once, as of the last time each was read, while the vaults the app is not
 *  in are read again. Each keeps only the rows the block can show. */
const PARTS_KEY = 'zn-mobile-widget-today-parts-v1'
let partsLoad: Promise<void> | null = null
let partsSaveTimer = 0
let partsSaved = ''

function isCachedPart(value: unknown): value is CachedPart {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return (
    typeof p.token === 'string' &&
    typeof p.name === 'string' &&
    Array.isArray(p.rows) &&
    Array.isArray(p.meetings) &&
    typeof p.ack === 'number' &&
    (p.count === undefined || typeof p.count === 'number')
  )
}

function loadParts(): Promise<void> {
  partsLoad ??= Preferences.get({ key: PARTS_KEY })
    .then(({ value }) => {
      if (!value) return
      const stored = JSON.parse(value) as unknown
      if (!Array.isArray(stored)) return
      // A share read this session is newer than any stored one.
      for (const part of stored) if (isCachedPart(part) && !todayParts.has(part.token)) todayParts.set(part.token, part)
    })
    .catch(() => {})
  return partsLoad
}

function savePartsSoon(): void {
  window.clearTimeout(partsSaveTimer)
  partsSaveTimer = window.setTimeout(() => {
    const value = JSON.stringify([...todayParts.values()])
    if (value === partsSaved) return
    partsSaved = value
    void Preferences.set({ key: PARTS_KEY, value }).catch(() => {})
  }, LEDGER_SAVE_MS)
}

/** What the block keeps of a vault's read: the rows it can show, and the
 *  meetings with only the fields the widget draws. */
function partOf(
  token: string,
  name: string,
  rows: TodayVaultPart['rows'],
  meetings: readonly TodayMeetingSource[],
  span: { todayIso: string; tomorrowIso: string },
  ack: number
): CachedPart {
  return {
    token,
    name,
    rows: capTodayTasks(rows, span.todayIso, span.tomorrowIso),
    count: rows.length,
    meetings: meetings.map(({ key, title, start, end, allDay }) => ({ key, title, start, end, allDay })),
    ack
  }
}

/** The last block built with every vault fresh, kept for a cold start
 *  (nothing is cached yet then, and the widget already shows this). */
const TODAY_KEY = 'zn-mobile-widget-today-v1'
let lastToday: WidgetToday | null = null
let lastTodayLoad: Promise<void> | null = null
let lastTodaySaveTimer = 0

function loadLastToday(): Promise<void> {
  lastTodayLoad ??= Preferences.get({ key: TODAY_KEY })
    .then(({ value }) => {
      if (lastToday || !value) return
      const parsed = JSON.parse(value) as Partial<WidgetToday> | null
      if (parsed && Array.isArray(parsed.tasks) && Array.isArray(parsed.events) && Array.isArray(parsed.vaults)) {
        lastToday = parsed as WidgetToday
      }
    })
    .catch(() => {})
  return lastTodayLoad
}

function saveLastTodaySoon(): void {
  window.clearTimeout(lastTodaySaveTimer)
  lastTodaySaveTimer = window.setTimeout(() => {
    if (lastToday) void Preferences.set({ key: TODAY_KEY, value: JSON.stringify(lastToday) }).catch(() => {})
  }, LEDGER_SAVE_MS)
}

/**
 * The Today widget's block: every open task from the open vault (core's
 * task cache) and from the phone's other vaults (widget-vaults.ts), in
 * Kiran's order, and today's and tomorrow's events from each vault's
 * calendars. A vault's ledger is only saved from a settled read: a
 * half-loaded list would forget the tasks it has yet to reach and date
 * them "now" when they come back. A vault not settled yet shows its last
 * good share; with none to show (a cold start), the last full block.
 */
async function buildToday(state: StoreState, now: Date): Promise<WidgetToday | null> {
  const root = state.vault?.root
  if (!root) return null
  const ack = actionsAck
  try {
    await Promise.all([loadLedger(), loadLastToday(), loadParts()])
    // Until the vaults are listed under the vault now open, which token is
    // whose is not known: rows would go out under the old vault's name.
    if (!widgetVaultsListed()) return withoutUndated(lastToday)
    const nowMs = now.getTime()
    const todayIso = toIsoDateLocal(now)
    const tomorrowIso = toIsoDateLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2)
    const fromIso = from.toISOString(), toIso = to.toISOString()
    const tasksSnap = getTasksSnapshot()
    // A remote workspace or a Files-app folder has no token: its store
    // root names it.
    const activeKey = activeWidgetVaultToken() ?? root
    const activeName = activeWidgetVaultName() || state.vault?.name?.trim() || 'Vault'
    const sides = sideWidgetVaults()
    const used: CachedPart[] = []
    let fresh = true
    let missing = false
    let ledgerChanged = false
    let partsChanged = false
    const fallBack = (token: string, name: string): void => {
      fresh = false
      const cached = todayParts.get(token)
      if (cached) used.push({ ...cached, name })
      else missing = true
    }

    // Core's list is this vault's only once its scan after the switch has
    // landed; before that it can still hold the last vault's tasks.
    if (tasksSettled && !tasksSnap.loading && taskVaultKey === activeVaultStateKey()) {
      const out = todayRowsForVault({
        vaultKey: activeKey,
        vaultName: activeName,
        tasks: tasksSnap.tasks,
        notes: state.notes,
        dailyNotes: await openVaultDailyNotes(root),
        showArchived: tasksSnap.showArchived,
        ledger: ledger[activeKey],
        now: nowMs,
        ticked: (t) => (t.kind === 'file' ? null : tickedLine(t.rawText))
      })
      const part = partOf(activeKey, activeName, out.rows, await openVaultMeetings(root, fromIso, toIso), { todayIso, tomorrowIso }, ack)
      todayParts.set(activeKey, part)
      partsChanged = true
      used.push(part)
      if (out.changed) {
        ledger[activeKey] = out.entry
        ledgerChanged = true
      }
    } else {
      fallBack(activeKey, activeName)
    }

    for (const side of sides) {
      if (!side.scanned || side.stale) {
        fallBack(side.token, side.name)
        continue
      }
      const out = todayRowsForVault({
        vaultKey: side.token,
        vaultName: side.name,
        tasks: side.tasks,
        notes: side.notes,
        dailyNotes: side.dailyNotes,
        showArchived: tasksSnap.showArchived,
        ledger: ledger[side.token],
        now: nowMs,
        ticked: (t) => (sideTaskTickable(t) ? tickedLine(t.rawText) : null)
      })
      const part = partOf(side.token, side.name, out.rows, await sideVaultMeetings(side.token, fromIso, toIso), { todayIso, tomorrowIso }, ack)
      todayParts.set(side.token, part)
      partsChanged = true
      used.push(part)
      if (out.changed) {
        ledger[side.token] = out.entry
        ledgerChanged = true
      }
    }
    if (ledgerChanged) saveLedgerSoon()
    const listed = new Set([activeKey, ...sides.map((s) => s.token)])
    for (const token of [...todayParts.keys()]) {
      if (listed.has(token)) continue
      todayParts.delete(token)
      partsChanged = true
    }
    if (partsChanged) savePartsSoon()

    if (missing && lastToday) return withoutUndated(lastToday)
    const block = composeToday(
      used,
      { todayIso, tomorrowIso, from: from.getTime(), to: to.getTime() },
      // A share kept from an earlier read has not seen the ticks applied
      // since: the widget keeps their marks until it has.
      { ready: !missing, actionsAck: Math.min(ack, ...used.map((p) => p.ack)) }
    )
    if (fresh) {
      lastToday = block
      saveLastTodaySoon()
    }
    return block
  } catch (err) {
    console.error('today widget data failed', err)
    return null
  }
}

async function buildSnapshot(state: StoreState, now: Date): Promise<Omit<WidgetSnapshot, 'generatedAt'>> {
  const style = getComputedStyle(document.documentElement)
  const today = getTodayTasks(now)
  const { tasks, counts } = selectWidgetTasks(today.tasks, today.overdueCount, toIsoDateLocal(now))
  return {
    version: WIDGET_SNAPSHOT_VERSION,
    vaultName: state.vault?.name ?? null,
    theme: themeFromTokens((token) => style.getPropertyValue(token), themeMode()),
    notes: selectWidgetNotes(state.notes, getPinnedNotes(activeVaultStateKey())),
    tasks,
    taskCounts: counts,
    tasksReady: tasksSettled,
    calendar: await buildCalendar(state, now),
    pinnedNote: await buildPinnedNote(state),
    today: await buildToday(state, now)
  }
}

async function publish(): Promise<void> {
  const state = getShellSnapshot()
  // No vault (onboarding, a switch in flight): keep whatever the widgets
  // already show rather than blanking them.
  if (!state.vault || !state.workspaceRestored) return
  let body: Omit<WidgetSnapshot, 'generatedAt'>
  try {
    body = await buildSnapshot(state, new Date())
  } catch (err) {
    console.error('widget snapshot failed', err)
    return
  }
  // The vault switched while the calendar was read: that publish is stale.
  if (getShellSnapshot().vault?.root !== state.vault.root) return
  const payload = JSON.stringify(body)
  if (payload === lastPayload) return
  lastPayload = payload
  lastPublishedAt = Date.now()
  const snapshot: WidgetSnapshot = { ...body, generatedAt: Date.now() }
  await ZenWidgets.update({ snapshot: JSON.stringify(snapshot) }).catch(() => {})
}

/** One publish at a time: building the calendar awaits note reads, and two
 *  overlapping publishes could land out of order. */
function publishNow(): void {
  if (inFlight) {
    publishAgain = true
    return
  }
  inFlight = publish().finally(() => {
    inFlight = null
    if (publishAgain) {
      publishAgain = false
      publishNow()
    }
  })
}

function schedule(): void {
  if (timer) return
  const wait = Math.max(PUBLISH_DEBOUNCE_MS, lastPublishedAt + PUBLISH_MIN_INTERVAL_MS - Date.now())
  timer = window.setTimeout(() => {
    timer = 0
    publishNow()
  }, wait)
}

function flush(): void {
  if (!timer) return
  window.clearTimeout(timer)
  timer = 0
  publishNow()
}

/**
 * Apply the Calendar widget's logged taps once the vault is ready, in the
 * order they were made, through core's own toggle, which finds the task
 * again or leaves it alone when its line changed. A tap the widget already
 * wrote goes through it too: it finds the line in the wanted state and
 * only rescans, and a later tap on the same task still wins. A tap that
 * cannot be applied yet stops the pass there, unacked, so nothing after it
 * jumps ahead. A tap logged against another vault is dropped: the same path
 * in this vault is a different note.
 */
async function applyWidgetActions(): Promise<void> {
  if (applyingActions || !actionsWanted) return
  const state = getShellSnapshot()
  const root = state.vault?.root
  if (!root || !state.workspaceRestored || !isMobileNoteIndexReady()) return
  applyingActions = true
  actionsWanted = false
  try {
    const actions = parseWidgetActions((await ZenWidgets.readActions()).actions)
    // The Today widget names vaults by switcher token: the list says which
    // one is open now and which are the other vaults it can write to.
    const activeToken = actions.some((a) => a.at > actionsAck && a.vaultKey !== root)
      ? await currentWidgetVaultToken()
      : activeWidgetVaultToken()
    let ack = actionsAck
    let blocked = false
    for (const action of actions) {
      if (action.at <= actionsAck) continue
      let result: string | null = null
      if (action.vaultKey === root || (activeToken !== null && action.vaultKey === activeToken)) {
        result = await setTaskChecked(action.id, seenLine(action), action.checked)
      } else if (isSideWidgetVault(action.vaultKey)) {
        result = await applySideTick(action, schedule)
      }
      if (result === 'retry') {
        blocked = true
        break
      }
      if (result === 'stale') {
        console.warn('[zen] a widget tick no longer matches its note; left alone:', action.path)
      }
      ack = Math.max(ack, action.at)
    }
    window.clearTimeout(actionsRetryTimer)
    if (blocked && actionsRetries < ACTIONS_MAX_RETRIES) {
      actionsRetries += 1
      actionsRetryTimer = window.setTimeout(() => {
        actionsWanted = true
        void applyWidgetActions()
      }, ACTIONS_RETRY_MS)
    } else if (!blocked) {
      actionsRetries = 0
    }
    if (ack > actionsAck) {
      actionsAck = ack
      lastPayload = ''
      schedule()
    }
  } catch (err) {
    console.error('widget actions failed', err)
  } finally {
    applyingActions = false
  }
}

function reconcileTasks(state: StoreState, prev: StoreState | null, tasks: TasksSnapshot, previousTasks: TasksSnapshot | null): void {
  if (!state.vault || !state.workspaceRestored || !isMobileNoteIndexReady()) return
  const key = activeVaultStateKey()
  if (key !== taskVaultKey) {
    taskVaultKey = key
    tasksSettled = false
    knownUpdatedAt = new Map(state.notes.map((n) => [n.path, n.updatedAt]))
    if (!tasks.loading) void refreshTasks()
    return
  }
  if (previousTasks?.loading && !tasks.loading) tasksSettled = true
  if (!prev || state.notes === prev.notes) return
  const changed: string[] = []
  const next = new Map<string, number>()
  for (const n of state.notes) {
    next.set(n.path, n.updatedAt)
    if (n.folder !== 'trash' && knownUpdatedAt.get(n.path) !== n.updatedAt) changed.push(n.path)
  }
  knownUpdatedAt = next
  if (changed.length === 0) return
  if (changed.length > RESCAN_BATCH_LIMIT) {
    if (!tasks.loading) void refreshTasks()
    return
  }
  for (const path of changed) void refreshTasks(path)
}

/** A background refresh's first step (background-refresh.ts): apply the
 *  widgets' logged task taps now, so a task ticked on the Home Screen is
 *  written to its note before the sync sends the vault. */
export async function applyWidgetActionsNow(): Promise<void> {
  actionsWanted = true
  actionsRetries = 0
  await applyWidgetActions()
}

/** How long a background refresh waits for core's task rescan after the
 *  sync before it publishes what it has. */
const REFRESH_TASKS_WAIT_MS = 6000
/** The sync's last write reaches the note index a moment after it resolves. */
const REFRESH_SETTLE_MS = 600

/** A background refresh's last step: read the other vaults again, let the
 *  open vault's task rescan finish (bounded), then publish at once rather
 *  than after the usual coalescing interval, and settle once the snapshot
 *  is written. */
export async function publishWidgetsNow(): Promise<void> {
  refreshSides(true)
  await new Promise((resolve) => window.setTimeout(resolve, REFRESH_SETTLE_MS))
  const deadline = Date.now() + REFRESH_TASKS_WAIT_MS
  while (getTasksSnapshot().loading && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 200))
  }
  window.clearTimeout(timer)
  timer = 0
  publishNow()
  while (inFlight) await inFlight.catch(() => {})
}

/** Start publishing; returns the teardown (tests / hot paths — the shell
 *  itself never stops). No-op off the native platform. */
export function installWidgetPublisher(): () => void {
  if (!Capacitor.isNativePlatform()) return () => {}
  let shell = getShellSnapshot()
  let tasks = getTasksSnapshot()
  const changed = (): void => {
    const nextShell = getShellSnapshot(), nextTasks = getTasksSnapshot()
    const previousShell = shell, previousTasks = tasks
    // Store subscriptions can fire synchronously when refreshTasks starts.
    shell = nextShell; tasks = nextTasks
    reconcileTasks(nextShell, previousShell, nextTasks, previousTasks)
    refreshSides(false)
    void applyWidgetActions()
    schedule()
  }
  const unsubShell = subscribeShell(changed)
  const unsubTasks = subscribeTasks(changed)
  const unsubSettings = subscribeSettings(schedule)
  const unsubPins = subscribePins(schedule)
  // A pin change is the user looking at the widget's content: publish it
  // now rather than after the usual coalescing interval.
  const unsubWidgetNote = subscribeWidgetNote(() => {
    window.clearTimeout(timer)
    timer = 0
    publishNow()
  })
  const appState = CapApp.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) {
      flush()
      return
    }
    actionsWanted = true
    actionsRetries = 0
    refreshSides(true)
    void applyWidgetActions()
  })
  // Other vaults change from other devices too; while the app is open they
  // are read again every few minutes (only those due, so this is cheap).
  const rescanTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshSides(false)
  }, SIDE_RESCAN_TICK_MS)
  reconcileTasks(getShellSnapshot(), null, getTasksSnapshot(), null)
  refreshSides(true)
  void applyWidgetActions()
  schedule()
  return () => {
    unsubShell(); unsubTasks(); unsubSettings()
    unsubPins()
    unsubWidgetNote()
    void appState.then((handle) => handle.remove()).catch(() => {})
    window.clearTimeout(timer)
    window.clearInterval(rescanTimer)
    timer = 0
  }
}
