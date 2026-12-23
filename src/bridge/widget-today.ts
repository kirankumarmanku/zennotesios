/**
 * The Today widget's block of the widget snapshot (ios/App/ZenWidgets/
 * TasksWidget.swift draws it): every open task from every vault on this
 * phone, then the day's calendar events, as the older Zotly app's Today
 * widget showed them.
 *
 * Which tasks: those with a day (Kiran, 2026-12-19): a due date of their
 * own, or, when undated, the date of the daily note or the day of the Quick
 * Note they sit in; undated tasks in other notes stay off. Order, as Kiran asked for
 * it: tasks due today (and overdue) first, then tasks due later, soonest
 * first (undated rows, which no longer reach the widget, would come last,
 * newest first by when they were created). The widget sorts again at
 * render time (a timeline entry at midnight moves tomorrow's tasks up
 * without the app running), so each row carries its due day and creation
 * time rather than only a position.
 *
 * ZenNotes keeps no creation time on a task line, so `createdAt` comes from,
 * in order: a stamp written on the line (`created:2026-11-20T09:30`, which
 * the older Zotly app wrote, `@created:…`, or Obsidian Tasks' `➕ 2026-11-20`);
 * the first time this phone saw the task (the ledger below); and, for the
 * tasks already in a vault the first time the ledger met it, the note's own
 * creation time, later lines counting as newer.
 *
 * Only pure helpers live here (node --test covers them); reading the vaults
 * and calendars is widget-vaults.ts, the publish is widgets.ts.
 */

import { completeRecurringTaskAtLine, repeatRuleOfLine } from '@zennotes/shared-domain/task-recurrence'
import { taskDay } from '@zennotes/shared-domain/task-planning'
import type { VaultTask } from '@zennotes/bridge-contract/tasks'

/** Rows the snapshot carries. The large widget shows about eight; the rest
 *  leave room for tomorrow's tasks to move up at midnight and for ticks. */
export const WIDGET_TODAY_MAX_TASKS = 40
export const WIDGET_TODAY_MAX_EVENTS = 24

export interface WidgetTodayTask {
  /** VaultTask id (`${sourcePath}#${taskIndex}`). */
  id: string
  path: string
  /** Which vault the task is in: its Vaults-sheet root token
   *  (`zn://vaults/…`, `zn://icloud-vaults/…`). A tap logs it, so the app
   *  ticks the task in that vault, and a row's link switches to it. */
  vaultKey: string
  /** The vault's name, for the row's badge when more than one vault shows. */
  vaultName: string
  noteTitle: string
  content: string
  /** YYYY-MM-DD or null. */
  due: string | null
  inProgress: boolean
  priority: string | null
  /** ms since epoch; see the header for where it comes from. */
  createdAt: number
  /** 0-based line of the task in its file. */
  line: number
  /** The line as it is on disk. */
  raw: string
  /** `raw` ticked, or null when the widget cannot tick it (a file task, a
   *  repeating task in a vault that is not open: only the app can). */
  toggled: string | null
}

export interface WidgetTodayEvent {
  key: string
  title: string
  /** ms since epoch; an all-day event starts at local midnight. */
  start: number
  end: number
  allDay: boolean
  vaultName: string
}

export interface WidgetToday {
  tasks: WidgetTodayTask[]
  /** Every open task, not just the rows that fit. */
  taskCount: number
  events: WidgetTodayEvent[]
  /** The vaults that contributed, in order; the badge shows only with two. */
  vaults: string[]
  /** Tasks past their due day, as of the day the snapshot was built. */
  overdueCount: number
  /** False until the open vault's first task scan has landed. */
  ready: boolean
  /** The newest widget tick the app has applied (WidgetActionLog). */
  actionsAck: number
}

/** A block saved by an older build can hold rows with no day; they stay
 *  off the widget. The count left is the rows kept. */
export function withoutUndated(block: WidgetToday | null): WidgetToday | null {
  if (!block || block.tasks.every((t) => t.due !== null)) return block
  const tasks = block.tasks.filter((t) => t.due !== null)
  return { ...block, tasks, taskCount: tasks.length }
}

/** What the selectors need from a task, wherever it was read. */
export interface TodayTaskSource {
  id: string
  sourcePath: string
  noteTitle: string
  noteFolder: string
  lineNumber: number
  taskIndex: number
  rawText: string
  content: string
  checked: boolean
  forwarded: boolean
  cancelled: boolean
  inProgress: boolean
  waiting: boolean
  due?: string
  dueInferred?: boolean
  /** A file task's planned day (frontmatter `scheduled`). */
  scheduled?: string
  priority?: string
  kind?: 'inline' | 'file'
  fields?: Readonly<Record<string, string>>
}

// ---------------------------------------------------------------------------
// Which tasks
// ---------------------------------------------------------------------------

/** Open work: not done, forwarded, cancelled or waiting on someone, in a note
 *  that still exists outside Trash (and Archive, unless the vault shows
 *  archived tasks), with some text to show. */
export function openTodayTasks<T extends TodayTaskSource>(
  tasks: readonly T[],
  livePaths: ReadonlySet<string>,
  showArchived = false
): T[] {
  return tasks.filter(
    (t) =>
      !t.checked &&
      !t.forwarded &&
      !t.cancelled &&
      !t.waiting &&
      t.noteFolder !== 'trash' &&
      (showArchived || t.noteFolder !== 'archive') &&
      livePaths.has(t.sourcePath) &&
      displayContent(t.content) !== ''
  )
}

/** A daily note's tasks are due on its day (DailyNotesSettings
 *  `tasksDueOnNoteDate`). Core matches the vault's own title pattern; this
 *  matches the default one (`yyyy-MM-dd`) in the notes area, which is what a
 *  vault this widget reads without opening it can tell. An explicit `due:`
 *  still wins. */
export function dailyNoteDue(
  title: string,
  folder: string,
  dailyNotes: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined
): string | null {
  if (!dailyNotes?.enabled || dailyNotes.tasksDueOnNoteDate === false) return null
  if (folder !== 'inbox') return null
  return isIsoDate(title) ? title : null
}

/** The notes context a task's day is read from: its note's creation time
 *  and title (a Quick Note's day) and the vault's daily-note settings. */
export interface TaskDayContext {
  dailyNotes: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined
  noteCreatedAt?: number
}

/** The day a Quick Note was made, or a meeting note's meeting is on, as
 *  core's home-today.ts quickNoteDay reads it: a date in its title (a meeting
 *  note is named "2026-11-25 1500 Design review"), else the file's creation
 *  time. */
export function quickNoteDay(title: string, createdAt: number | undefined): string | null {
  const m = title.match(/\b\d{4}-\d{2}-\d{2}\b/u)
  if (m && isIsoDate(m[0])) return m[0]
  return createdAt && Number.isFinite(createdAt) && createdAt > 0 ? isoDay(createdAt) : null
}

/** A meeting note: in Inbox/Meetings or a folder inside it, where Create
 *  note on a calendar meeting puts it (core's meetings-list.ts). The first
 *  directory is the notes area's own, unless the area is the vault root. */
export function inMeetingsFolder(t: Pick<TodayTaskSource, 'noteFolder' | 'sourcePath'>): boolean {
  if (t.noteFolder !== 'inbox') return false
  const dirs = t.sourcePath.split('/').slice(0, -1)
  return dirs[0] === 'Meetings' || dirs[1] === 'Meetings'
}

/**
 * The day a task sits on, as Home places it (core's home-today.ts
 * homeDatedTasks, then `taskDay`), Kiran's "effective date" (2026-12-19):
 * its own due date wins; an undated task in a daily note takes the note's
 * date, whether or not the vault's "Tasks are due on the note's date" switch
 * is on; an undated task in a Quick Note takes the day the note was made,
 * and one in a meeting note the meeting's day (Kiran, 2026-12-23). Null for
 * an undated task in any other note: it stays off the widget.
 */
export function widgetTaskDay(t: TodayTaskSource, todayIso: string, ctx?: TaskDayContext): string | null {
  let due = t.due
  let inferred = Boolean(t.due && t.dueInferred)
  if (!due && !t.forwarded) {
    const daily = ctx?.dailyNotes?.enabled
      ? dailyNoteDue(t.noteTitle, t.noteFolder, { ...ctx.dailyNotes, tasksDueOnNoteDate: true })
      : null
    const made =
      daily ?? (t.noteFolder === 'quick' || inMeetingsFolder(t) ? quickNoteDay(t.noteTitle, ctx?.noteCreatedAt) : null)
    if (made) {
      due = made
      inferred = true
    }
  }
  if (!due) return null
  return taskDay({ ...t, due, dueInferred: inferred, tags: [] } as unknown as VaultTask, todayIso) ?? null
}

/** Home's rule (HomeView, home-today.ts homeTaskList): what is due today or
 *  overdue, and with nothing due, what is coming up on a later day. Never a
 *  task without a day. The widget applies it again at render time
 *  (TasksWidget.swift TodayOrder.shown), since "today" moves at midnight. */
export function homeRuleTasks<T extends OrderableTask>(tasks: readonly T[], todayIso: string): T[] {
  const dated = orderTodayTasks(tasks.filter((t) => t.due !== null), todayIso)
  const now = dated.filter((t) => t.due! <= todayIso)
  return now.length > 0 ? now : dated
}

function isoDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(y!, m! - 1, d!)
  return date.getFullYear() === y && date.getMonth() === m! - 1 && date.getDate() === d
}

// ---------------------------------------------------------------------------
// When a task was created
// ---------------------------------------------------------------------------

const ZOTLY_CREATED_RE = /(?:^|\s)created:(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?\b/i
const OBSIDIAN_CREATED_RE = /➕\s*(\d{4}-\d{2}-\d{2})/u

function localMs(day: string, hour = '0', minute = '0'): number | null {
  if (!isIsoDate(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  const h = Number(hour), min = Number(minute)
  if (!(h >= 0 && h < 24 && min >= 0 && min < 60)) return null
  return new Date(y!, m! - 1, d!, h, min).getTime()
}

/** A creation stamp written on the task line itself, as local ms. */
export function createdStamp(rawText: string, fields?: Readonly<Record<string, string>>): number | null {
  const field = fields?.created
  if (field) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:t(\d{2}):(\d{2}))?/i.exec(field)
    const ms = m ? localMs(m[1]!, m[2], m[3]) : null
    if (ms !== null) return ms
  }
  let m = ZOTLY_CREATED_RE.exec(rawText)
  if (m) {
    const ms = localMs(m[1]!, m[2], m[3])
    if (ms !== null) return ms
  }
  m = OBSIDIAN_CREATED_RE.exec(rawText)
  return m ? localMs(m[1]!) : null
}

/** The task's text as a row shows it: core already strips the checkbox and
 *  its own tokens; the older app's `created:` stamp and Obsidian's ➕ date
 *  go too. */
export function displayContent(content: string): string {
  return content
    .replace(/(^|\s)created:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?\b/gi, '$1')
    .replace(/➕\s*\d{4}-\d{2}-\d{2}/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** One vault's first sightings: task key -> [first seen ms, taskIndex]. */
export interface TaskLedgerEntry {
  seen: Record<string, [number, number]>
  /** When this vault was last sighted (ms), for `lastSightingAt`. */
  at?: number
}
export type TaskLedger = Readonly<Record<string, TaskLedgerEntry>>

export function parseTaskLedger(raw: string | null | undefined): Record<string, TaskLedgerEntry> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, TaskLedgerEntry> = {}
    for (const [vault, value] of Object.entries(parsed as Record<string, unknown>)) {
      const seen = (value as { seen?: unknown } | null)?.seen
      if (!seen || typeof seen !== 'object' || Array.isArray(seen)) continue
      const clean: Record<string, [number, number]> = {}
      for (const [key, pair] of Object.entries(seen as Record<string, unknown>)) {
        if (Array.isArray(pair) && typeof pair[0] === 'number' && typeof pair[1] === 'number') {
          clean[key] = [pair[0], pair[1]]
        }
      }
      const at = (value as { at?: unknown }).at
      out[vault] = typeof at === 'number' && Number.isFinite(at) ? { seen: clean, at } : { seen: clean }
    }
    return out
  } catch {
    return {}
  }
}

/** Same task, same key: its note and its text, case and spacing aside.
 *  Ticking a task off and on, or moving lines around it, keeps the key. */
export function taskLedgerKey(t: Pick<TodayTaskSource, 'sourcePath' | 'content'>): string {
  return `${t.sourcePath}\n${displayContent(t.content).toLowerCase().replace(/\s+/g, ' ')}`
}

export interface StampInput {
  sourcePath: string
  content: string
  taskIndex: number
  lineNumber: number
  rawText: string
  fields?: Readonly<Record<string, string>>
  /** The note's createdAt (ms). */
  noteCreatedAt: number
}

/**
 * Creation times for one vault's open tasks, and that vault's ledger after
 * this sighting (pruned to the tasks present, so it never grows past them).
 *
 * The first time a vault is met, each task takes its note's creation time,
 * a millisecond per line later for every line down, so a note's newer lines
 * sort above its older ones. After that a task the ledger has not seen was
 * written since: it takes `now`, unless its note was itself created after
 * the last sighting (a note synced in from another device), when the note's
 * time says more. A task whose text was edited keeps the time of the one it
 * replaced at the same place in the same note. A stamp on the line beats
 * all of these.
 */
export function stampTaskCreation(
  previous: TaskLedgerEntry | undefined,
  tasks: readonly StampInput[],
  now: number,
  lastSightingAt = 0
): { created: number[]; entry: TaskLedgerEntry } {
  const seen: Record<string, [number, number]> = {}
  const created: number[] = []
  const keys = tasks.map(taskLedgerKey)
  const present = new Set(keys)
  // Keys that were there last time and are gone now, by note and index: the
  // tasks an edit could have turned into a new key.
  const vanished = new Map<string, number>()
  if (previous) {
    for (const [key, [at, index]] of Object.entries(previous.seen)) {
      if (present.has(key)) continue
      const path = key.slice(0, key.indexOf('\n'))
      vanished.set(`${path}\n${index}`, at)
    }
  }
  tasks.forEach((t, i) => {
    const key = keys[i]!
    let at: number
    const known = previous?.seen[key]
    if (!previous) {
      at = t.noteCreatedAt + t.lineNumber
    } else if (known) {
      at = known[0]
    } else {
      const edited = vanished.get(`${t.sourcePath}\n${t.taskIndex}`)
      if (edited !== undefined) at = edited
      else if (t.noteCreatedAt > lastSightingAt) at = t.noteCreatedAt + t.lineNumber
      else at = now + t.lineNumber
    }
    // Two lines with the same text in one note share a key; the first wins.
    if (!seen[key]) seen[key] = [at, t.taskIndex]
    created.push(createdStamp(t.rawText, t.fields) ?? at)
  })
  return { created, entry: { seen } }
}

// ---------------------------------------------------------------------------
// Order and size
// ---------------------------------------------------------------------------

/**
 * Kiran's order: tasks due today (with overdue ones, which keep their red
 * label), then tasks due on a later day, soonest first, then tasks with no
 * due date. Within today's group and the undated group, newest created
 * first; ties keep their order. The Swift side applies the same rule at
 * render time (TasksWidget.swift), since "today" moves at midnight.
 */
export function orderTodayTasks<T extends OrderableTask>(
  tasks: readonly T[],
  todayIso: string
): T[] {
  const group = (t: T): number => (t.due === null ? 2 : t.due <= todayIso ? 0 : 1)
  const text = (a: string | undefined, b: string | undefined): number => {
    const x = a ?? '', y = b ?? ''
    return x === y ? 0 : x < y ? -1 : 1
  }
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => {
      const ga = group(a.task), gb = group(b.task)
      if (ga !== gb) return ga - gb
      if (ga === 1 && a.task.due !== b.task.due) return a.task.due! < b.task.due! ? -1 : 1
      if (a.task.createdAt !== b.task.createdAt) return b.task.createdAt - a.task.createdAt
      // Ties (tasks first seen together share a time) break on where the
      // task lives, not on which vault happens to be open, so switching
      // vaults leaves the list as it was.
      return (
        text(a.task.vaultKey, b.task.vaultKey) ||
        text(a.task.path, b.task.path) ||
        (a.task.line ?? 0) - (b.task.line ?? 0) ||
        a.index - b.index
      )
    })
    .map((x) => x.task)
}

/** What ordering reads from a row. */
export interface OrderableTask {
  due: string | null
  createdAt: number
  vaultKey?: string
  path?: string
  line?: number
}

/** The rows the snapshot carries: in order, cut to `max`, but never cutting
 *  a task due by tomorrow (tomorrow's move to the top at midnight, when the
 *  app may not run to publish again). */
export function capTodayTasks<T extends OrderableTask>(
  tasks: readonly T[],
  todayIso: string,
  tomorrowIso: string,
  max = WIDGET_TODAY_MAX_TASKS
): T[] {
  const ordered = orderTodayTasks(tasks, todayIso)
  const soon = (t: T): boolean => t.due !== null && t.due <= tomorrowIso
  const keep = new Set<T>(ordered.filter(soon))
  for (const t of ordered) {
    if (keep.size >= Math.max(max, ordered.filter(soon).length)) break
    keep.add(t)
  }
  return ordered.filter((t) => keep.has(t))
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export interface TodayMeetingSource {
  key: string
  title: string
  /** ISO in UTC, or YYYY-MM-DD for an all-day event. */
  start: string
  end: string
  allDay: boolean
}

function eventMs(value: string, allDay: boolean): number | null {
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(value)) return localMs(value.slice(0, 10))
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Today's and tomorrow's events from every vault's calendars, each once
 * (two vaults showing the same calendar list its events twice; the title
 * and start time say it is the same one), in start order with a day's
 * all-day events first. Tomorrow's ride along so the widget has them when
 * midnight comes.
 */
export function selectTodayEvents(
  byVault: ReadonlyArray<{ vaultName: string; meetings: readonly TodayMeetingSource[] }>,
  from: number,
  to: number,
  max = WIDGET_TODAY_MAX_EVENTS
): WidgetTodayEvent[] {
  const out: WidgetTodayEvent[] = []
  const seen = new Set<string>()
  for (const { vaultName, meetings } of byVault) {
    for (const m of meetings) {
      const start = eventMs(m.start, m.allDay)
      let end = eventMs(m.end, m.allDay)
      if (start === null) continue
      if (end === null || end < start) end = start
      if (end <= from && !(end === start && start >= from)) continue
      if (start >= to) continue
      const title = m.title.trim() || 'Untitled event'
      const dedupe = `${title.toLowerCase().replace(/\s+/g, ' ')}\n${start}\n${m.allDay}`
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      out.push({ key: m.key, title, start, end, allDay: m.allDay, vaultName })
    }
  }
  const dayOf = (ms: number): number => {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  out.sort((a, b) => {
    const da = dayOf(a.start), db = dayOf(b.start)
    if (da !== db) return da - db
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1
    return a.start - b.start || a.title.localeCompare(b.title)
  })
  return out.slice(0, max)
}

// ---------------------------------------------------------------------------
// The whole block
// ---------------------------------------------------------------------------

/** One vault's share of the block: its open tasks and its meetings. */
export interface TodayVaultPart {
  token: string
  name: string
  rows: readonly WidgetTodayTask[]
  /** Every open task in the vault, when `rows` were cut to the ones the
   *  block can show (capTodayTasks keeps all a merged cut needs). */
  count?: number
  meetings: readonly TodayMeetingSource[]
}

/**
 * The block from each vault's part. Vaults go in token order whichever is
 * open, so the same vaults give the same block before and after a switch.
 */
export function composeToday(
  parts: readonly TodayVaultPart[],
  span: { todayIso: string; tomorrowIso: string; from: number; to: number },
  extra: { ready: boolean; actionsAck: number }
): WidgetToday {
  // A part saved by an older build can still hold undated rows; they stay
  // out here too, and such a part's count is the dated rows it kept.
  const ordered = [...parts]
    .sort((a, b) => (a.token === b.token ? 0 : a.token < b.token ? -1 : 1))
    .map((p) => {
      const dated = p.rows.filter((r) => r.due !== null)
      return dated.length === p.rows.length ? p : { ...p, rows: dated, count: dated.length }
    })
  const rows = ordered.flatMap((p) => p.rows)
  return {
    tasks: capTodayTasks(rows, span.todayIso, span.tomorrowIso),
    taskCount: ordered.reduce((n, p) => n + (p.count ?? p.rows.length), 0),
    events: selectTodayEvents(
      ordered.map((p) => ({ vaultName: p.name, meetings: p.meetings })),
      span.from,
      span.to
    ),
    vaults: ordered.map((p) => p.name),
    overdueCount: rows.filter((r) => r.due !== null && r.due < span.todayIso).length,
    ready: extra.ready,
    actionsAck: extra.actionsAck
  }
}

// ---------------------------------------------------------------------------
// Ticks in a vault that is not open
// ---------------------------------------------------------------------------

/** Which line a widget tick rewrites in a note (`seen` is the line the
 *  widget showed, `wanted` the one it asked for): where it was, or the one
 *  line elsewhere that reads the same when lines above it moved. */
export function locateTick(
  lines: readonly string[],
  line: number,
  seen: string,
  wanted: string
): { index: number } | 'unchanged' | 'stale' {
  const bare = (value: string | undefined): string | undefined => value?.replace(/\r$/, '')
  if (bare(lines[line]) === seen) return { index: line }
  if (bare(lines[line]) === wanted) return 'unchanged'
  const matches: number[] = []
  let wantedElsewhere = false
  lines.forEach((value, i) => {
    if (bare(value) === seen) matches.push(i)
    else if (bare(value) === wanted) wantedElsewhere = true
  })
  if (matches.length === 1) return { index: matches[0]! }
  if (matches.length === 0 && wantedElsewhere) return 'unchanged'
  return 'stale'
}

/**
 * A widget tick applied to a note's text in a vault that is not open, as
 * core applies one in the open vault: ticking a repeating task writes its
 * next occurrence above it and keeps the ticked line as its record
 * (shared-domain's completeRecurringTaskAtLine, the one core uses), and
 * any other task's line becomes the one the widget asked for. `fallbackDue`
 * is the due date the task shows when none is written on its line.
 */
export function tickNoteBody(
  body: string,
  tick: { line: number; seen: string; wanted: string; checked: boolean },
  opts: { today: string; fallbackDue?: string }
): { body: string } | 'unchanged' | 'stale' {
  const lines = body.split('\n')
  const found = locateTick(lines, tick.line, tick.seen, tick.wanted)
  if (found === 'unchanged' || found === 'stale') return found
  if (tick.checked && repeatRuleOfLine(tick.seen)) {
    const done = completeRecurringTaskAtLine(body, found.index, {
      today: opts.today,
      ...(opts.fallbackDue ? { fallbackDue: opts.fallbackDue } : {})
    })
    if (done) return { body: done.body }
  }
  const cr = lines[found.index]!.endsWith('\r') ? '\r' : ''
  lines[found.index] = tick.wanted + cr
  return { body: lines.join('\n') }
}

// ---------------------------------------------------------------------------
// One vault's rows
// ---------------------------------------------------------------------------

export interface TodayVaultInput<T extends TodayTaskSource> {
  vaultKey: string
  vaultName: string
  tasks: readonly T[]
  notes: ReadonlyArray<{ path: string; createdAt: number }>
  dailyNotes: { enabled?: boolean; tasksDueOnNoteDate?: boolean } | undefined
  showArchived: boolean
  ledger: TaskLedgerEntry | undefined
  now: number
  /** The line ticked, or null when the widget may not tick this task. */
  ticked: (task: T) => string | null
}

/** One vault's open tasks as widget rows, with its ledger after this
 *  sighting (`changed` when that is worth saving). */
export function todayRowsForVault<T extends TodayTaskSource>(
  input: TodayVaultInput<T>
): { rows: WidgetTodayTask[]; entry: TaskLedgerEntry; changed: boolean } {
  const todayIso = isoDay(input.now)
  const created = new Map(input.notes.map((n) => [n.path, n.createdAt]))
  const open = openTodayTasks(input.tasks, new Set(created.keys()), input.showArchived)
  const stamps = stampTaskCreation(
    input.ledger,
    open.map((t) => ({
      sourcePath: t.sourcePath,
      content: t.content,
      taskIndex: t.taskIndex,
      lineNumber: t.lineNumber,
      rawText: t.rawText,
      fields: t.fields,
      noteCreatedAt: created.get(t.sourcePath) ?? input.now
    })),
    input.now,
    input.ledger?.at ?? 0
  )
  const before = input.ledger ? JSON.stringify(input.ledger.seen) : null
  const changed = before !== JSON.stringify(stamps.entry.seen)
  const entry: TaskLedgerEntry = { seen: stamps.entry.seen, at: changed ? input.now : (input.ledger?.at ?? input.now) }
  // A task shows only with a day (widgetTaskDay: its own due date, or a daily
  // note's or Quick Note's date); the rest stay in the app's Tasks view. They are still stamped above, so one that
  // gets a date later keeps when it was first seen.
  const rows = open.map((t, i): WidgetTodayTask => {
    const ticked = input.ticked(t)
    return {
      id: t.id,
      path: t.sourcePath,
      vaultKey: input.vaultKey,
      vaultName: input.vaultName,
      noteTitle: t.noteTitle,
      content: displayContent(t.content),
      due: widgetTaskDay(t, todayIso, { dailyNotes: input.dailyNotes, noteCreatedAt: created.get(t.sourcePath) }),
      inProgress: t.inProgress,
      priority: t.priority ?? null,
      createdAt: stamps.created[i]!,
      line: t.lineNumber,
      raw: t.rawText,
      toggled: ticked && ticked !== t.rawText ? ticked : null
    }
  }).filter((row) => row.due !== null)
  return { rows, entry, changed }
}
