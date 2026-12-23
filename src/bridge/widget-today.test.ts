import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  capTodayTasks,
  composeToday,
  createdStamp,
  dailyNoteDue,
  displayContent,
  locateTick,
  openTodayTasks,
  orderTodayTasks,
  parseTaskLedger,
  selectTodayEvents,
  stampTaskCreation,
  tickNoteBody,
  todayRowsForVault,
  homeRuleTasks,
  widgetTaskDay,
  withoutUndated,
  type StampInput,
  type TodayTaskSource,
  type WidgetTodayTask
} from './widget-today.ts'

function task(over: Partial<TodayTaskSource> = {}): TodayTaskSource {
  return {
    id: 'inbox/a.md#0',
    sourcePath: 'inbox/a.md',
    noteTitle: 'a',
    noteFolder: 'inbox',
    lineNumber: 0,
    taskIndex: 0,
    rawText: '- [ ] Do it',
    content: 'Do it',
    checked: false,
    forwarded: false,
    cancelled: false,
    inProgress: false,
    waiting: false,
    ...over
  }
}

test('openTodayTasks keeps open work in live notes only', () => {
  const live = new Set(['inbox/a.md', 'archive/b.md'])
  const tasks = [
    task({ id: 'open' }),
    task({ id: 'done', checked: true }),
    task({ id: 'fwd', forwarded: true }),
    task({ id: 'cancel', cancelled: true }),
    task({ id: 'wait', waiting: true }),
    task({ id: 'started', inProgress: true }),
    task({ id: 'gone', sourcePath: 'inbox/gone.md' }),
    task({ id: 'archived', sourcePath: 'archive/b.md', noteFolder: 'archive' }),
    task({ id: 'empty', content: '  created:2026-01-01 ' })
  ]
  assert.deepEqual(openTodayTasks(tasks, live).map((t) => t.id), ['open', 'started'])
  assert.deepEqual(openTodayTasks(tasks, live, true).map((t) => t.id), ['open', 'started', 'archived'])
})

test('dailyNoteDue reads the default daily title when the setting is on', () => {
  const on = { enabled: true }
  assert.equal(dailyNoteDue('2026-11-27', 'inbox', on), '2026-11-27')
  assert.equal(dailyNoteDue('2026-11-27', 'inbox', { enabled: true, tasksDueOnNoteDate: false }), null)
  assert.equal(dailyNoteDue('2026-11-27', 'inbox', { enabled: false }), null)
  assert.equal(dailyNoteDue('2026-11-27', 'archive', on), null)
  assert.equal(dailyNoteDue('2026-02-30', 'inbox', on), null)
  assert.equal(dailyNoteDue('Groceries', 'inbox', on), null)
})

test('createdStamp reads the older app, field and Obsidian stamps', () => {
  assert.equal(createdStamp('- [ ] Call created:2026-11-20T09:30'), new Date(2026, 10, 20, 9, 30).getTime())
  assert.equal(createdStamp('- [ ] Call created:2026-11-20'), new Date(2026, 10, 20).getTime())
  assert.equal(createdStamp('- [ ] Call ➕ 2026-11-19'), new Date(2026, 10, 19).getTime())
  assert.equal(createdStamp('- [ ] Call', { created: '2026-11-18' }), new Date(2026, 10, 18).getTime())
  assert.equal(createdStamp('- [ ] Call created:2026-13-40'), null)
  assert.equal(createdStamp('- [ ] Recreated:2026-11-20 nothing'), null)
  assert.equal(createdStamp('- [ ] Call'), null)
})

test('displayContent drops creation stamps', () => {
  assert.equal(displayContent('Call Anil created:2026-11-20T09:30'), 'Call Anil')
  assert.equal(displayContent('Call ➕ 2026-11-19 Anil'), 'Call Anil')
  assert.equal(displayContent('Plain'), 'Plain')
})

test('parseTaskLedger drops anything malformed', () => {
  assert.deepEqual(parseTaskLedger(null), {})
  assert.deepEqual(parseTaskLedger('nope'), {})
  assert.deepEqual(
    parseTaskLedger(JSON.stringify({ v: { seen: { k: [5, 1], bad: [1], worse: 'x' } }, w: 3 })),
    { v: { seen: { k: [5, 1] } } }
  )
})

function stamp(over: Partial<StampInput>): StampInput {
  return { sourcePath: 'inbox/a.md', content: 'x', taskIndex: 0, lineNumber: 0, rawText: '- [ ] x', noteCreatedAt: 1000, ...over }
}

test('stampTaskCreation seeds from the note, then remembers first sightings', () => {
  const first = stampTaskCreation(undefined, [
    stamp({ content: 'older', lineNumber: 2, taskIndex: 0 }),
    stamp({ content: 'newer', lineNumber: 5, taskIndex: 1 })
  ], 9_000_000)
  assert.deepEqual(first.created, [1002, 1005])

  // A task added to an existing note later is "now"; known ones keep theirs.
  const second = stampTaskCreation(first.entry, [
    stamp({ content: 'older', lineNumber: 2, taskIndex: 0 }),
    stamp({ content: 'newer', lineNumber: 5, taskIndex: 1 }),
    stamp({ content: 'brand new', lineNumber: 6, taskIndex: 2 })
  ], 9_000_000, 8_000_000)
  assert.deepEqual(second.created, [1002, 1005, 9_000_006])

  // Editing a task's text keeps its time; a vanished task leaves the ledger.
  const third = stampTaskCreation(second.entry, [
    stamp({ content: 'older, reworded', lineNumber: 2, taskIndex: 0 }),
    stamp({ content: 'brand new', lineNumber: 5, taskIndex: 1 })
  ], 9_500_000, 9_000_000)
  assert.deepEqual(third.created, [1002, 9_000_006])
  assert.equal(Object.keys(third.entry.seen).length, 2)

  // A note created since the last sighting (synced in) gives its own time.
  const fourth = stampTaskCreation(third.entry, [
    stamp({ sourcePath: 'inbox/b.md', content: 'synced', lineNumber: 3, noteCreatedAt: 9_200_000 })
  ], 9_600_000, 9_100_000)
  assert.deepEqual(fourth.created, [9_200_003])

  // A stamp on the line wins over everything.
  const fifth = stampTaskCreation(undefined, [stamp({ rawText: '- [ ] x created:2026-11-20' })], 9_000_000)
  assert.deepEqual(fifth.created, [new Date(2026, 10, 20).getTime()])
})

test('orderTodayTasks: today and overdue, then later due dates, then undated', () => {
  const rows = [
    { id: 'old', due: null, createdAt: 1 },
    { id: 'today-old', due: '2026-11-27', createdAt: 2 },
    { id: 'overdue-new', due: '2026-11-20', createdAt: 50 },
    { id: 'today-new', due: '2026-11-27', createdAt: 9 },
    { id: 'future-late', due: '2026-12-10', createdAt: 20 },
    { id: 'future-soon', due: '2026-11-29', createdAt: 3 },
    { id: 'newest', due: null, createdAt: 99 }
  ]
  assert.deepEqual(
    orderTodayTasks(rows, '2026-11-27').map((r) => r.id),
    ['overdue-new', 'today-new', 'today-old', 'future-soon', 'future-late', 'newest', 'old']
  )
})

test('capTodayTasks keeps everything due by tomorrow past the cap', () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, due: null, createdAt: 100 + i })),
    { id: 'later', due: '2026-12-01', createdAt: 5 },
    { id: 'tomorrow', due: '2026-11-28', createdAt: 1 },
    { id: 'today', due: '2026-11-27', createdAt: 0 },
    { id: 'late', due: '2026-11-25', createdAt: 0 }
  ]
  assert.deepEqual(
    capTodayTasks(rows, '2026-11-27', '2026-11-28', 4).map((r) => r.id),
    ['today', 'late', 'tomorrow', 'later']
  )
  assert.deepEqual(
    capTodayTasks(rows, '2026-11-27', '2026-11-28', 2).map((r) => r.id),
    ['today', 'late', 'tomorrow']
  )
})

test('selectTodayEvents dedupes across vaults and sorts all-day first', () => {
  const from = new Date(2026, 10, 27).getTime()
  const to = new Date(2026, 10, 29).getTime()
  const at = (h: number, day = 27): string => new Date(2026, 10, day, h).toISOString()
  const events = selectTodayEvents(
    [
      {
        vaultName: 'Work',
        meetings: [
          { key: 'b', title: 'Standup', start: at(10), end: at(10.5), allDay: false },
          { key: 'y', title: 'Yesterday', start: at(9, 26), end: at(10, 26), allDay: false },
          { key: 'h', title: 'Holiday', start: '2026-11-27', end: '2026-11-28', allDay: true },
          { key: 't', title: 'Tomorrow', start: at(9, 28), end: at(10, 28), allDay: false },
          { key: 'z', title: 'Too late', start: at(9, 29), end: at(10, 29), allDay: false }
        ]
      },
      {
        vaultName: 'Personal',
        meetings: [
          { key: 'b2', title: 'standup', start: at(10), end: at(10.5), allDay: false },
          { key: 'c', title: 'Dentist', start: at(8), end: at(9), allDay: false }
        ]
      }
    ],
    from,
    to
  )
  assert.deepEqual(events.map((e) => `${e.title}/${e.vaultName}`), [
    'Holiday/Work',
    'Dentist/Personal',
    'Standup/Work',
    'Tomorrow/Work'
  ])
  assert.equal(events[0]!.start, from)
})

test('locateTick finds the line where it was, or alone elsewhere', () => {
  const lines = ['# Note', '- [ ] a', '- [ ] b\r', '- [x] c']
  assert.deepEqual(locateTick(lines, 1, '- [ ] a', '- [x] a'), { index: 1 })
  assert.deepEqual(locateTick(lines, 2, '- [ ] b', '- [x] b'), { index: 2 })
  assert.deepEqual(locateTick(lines, 0, '- [ ] a', '- [x] a'), { index: 1 })
  assert.equal(locateTick(lines, 3, '- [ ] c', '- [x] c'), 'unchanged')
  assert.equal(locateTick(lines, 1, '- [ ] gone', '- [x] gone'), 'stale')
  assert.equal(locateTick(['- [ ] a', '- [ ] a'], 5, '- [ ] a', '- [x] a'), 'stale')
})

test('todayRowsForVault builds rows with due days, stamps and ticks', () => {
  const tasks = [
    task({ id: 'inbox/2026-11-27.md#0', sourcePath: 'inbox/2026-11-27.md', noteTitle: '2026-11-27', lineNumber: 3, rawText: '- [ ] Daily one', content: 'Daily one' }),
    task({ id: 'inbox/a.md#0', lineNumber: 1, rawText: '- [ ] Call created:2026-11-20', content: 'Call created:2026-11-20', due: '2026-11-30' }),
    task({ id: 'inbox/a.md#1', taskIndex: 1, lineNumber: 2, kind: 'file', checked: true })
  ]
  const out = todayRowsForVault({
    vaultKey: 'zn://vaults/Work',
    vaultName: 'Work',
    tasks,
    notes: [{ path: 'inbox/a.md', createdAt: 500 }, { path: 'inbox/2026-11-27.md', createdAt: 700 }],
    dailyNotes: { enabled: true },
    showArchived: false,
    ledger: undefined,
    now: 9_000,
    ticked: (t) => (t.kind === 'file' ? null : t.rawText.replace('[ ]', '[x]'))
  })
  assert.equal(out.changed, true)
  assert.equal(out.entry.at, 9_000)
  // The daily note's undated task takes the note's date (Kiran, 2026-12-19).
  assert.deepEqual(out.rows.map((r) => [r.id, r.due, r.createdAt, r.content, r.toggled]), [
    ['inbox/2026-11-27.md#0', '2026-11-27', 703, 'Daily one', '- [x] Daily one'],
    ['inbox/a.md#0', '2026-11-30', new Date(2026, 10, 20).getTime(), 'Call', '- [x] Call created:2026-11-20']
  ])
  const again = todayRowsForVault({ ...{
    vaultKey: 'zn://vaults/Work', vaultName: 'Work', tasks, dailyNotes: undefined, showArchived: false,
    notes: [{ path: 'inbox/a.md', createdAt: 500 }, { path: 'inbox/2026-11-27.md', createdAt: 700 }],
    ticked: () => null
  }, ledger: out.entry, now: 20_000 })
  assert.equal(again.changed, false)
  assert.equal(again.entry.at, 9_000)
  assert.deepEqual(again.rows.map((r) => r.id), ['inbox/a.md#0'])
})

test("todayRowsForVault lists dated tasks and daily-note and Quick Note tasks, but stamps them all (Kiran, 2026-12-19)", () => {
  const made = new Date(2026, 11, 18, 21, 30).getTime()
  const tasks = [
    task({ id: 'inbox/b.md#0', sourcePath: 'inbox/a.md', taskIndex: 2, lineNumber: 2, rawText: '- [ ] Water the plants', content: 'Water the plants', due: '2026-12-08', dueInferred: true }),
    task({ id: 'inbox/2026-12-08.md#0', sourcePath: 'inbox/2026-12-08.md', noteTitle: '2026-12-08', rawText: '- [ ] Call Sam', content: 'Call Sam' }),
    task({ id: 'inbox/a.md#0', rawText: '- [ ] Fix the bike', content: 'Fix the bike' }),
    task({ id: 'inbox/a.md#1', taskIndex: 1, lineNumber: 1, rawText: '- [ ] Pay rent due:2026-12-10', content: 'Pay rent', due: '2026-12-10' }),
    task({ id: 'inbox/Ideas.md#0', sourcePath: 'inbox/Ideas.md', noteTitle: 'Ideas', rawText: '- [ ] Read the lease', content: 'Read the lease' }),
    task({ id: 'quick/Buy milk.md#0', sourcePath: 'quick/Buy milk.md', noteTitle: 'Buy milk', noteFolder: 'quick', rawText: '- [ ] Buy milk', content: 'Buy milk' })
  ]
  const out = todayRowsForVault({
    vaultKey: 'zn://vaults/Home',
    vaultName: 'Home',
    tasks,
    notes: [
      { path: 'inbox/a.md', createdAt: 500 },
      { path: 'inbox/2026-12-08.md', createdAt: 700 },
      { path: 'inbox/Ideas.md', createdAt: 800 },
      { path: 'quick/Buy milk.md', createdAt: made }
    ],
    // The switch is off; the widget dates a daily note's tasks all the same.
    dailyNotes: { enabled: true, tasksDueOnNoteDate: false },
    showArchived: false,
    ledger: undefined,
    now: 9_000,
    ticked: (t) => t.rawText.replace('[ ]', '[x]')
  })
  assert.deepEqual(out.rows.map((r) => [r.content, r.due]), [
    ['Water the plants', '2026-12-08'],
    ['Call Sam', '2026-12-08'],
    ['Pay rent', '2026-12-10'],
    ['Buy milk', '2026-12-18']
  ])
  // The rest are still in the ledger, so a date added later keeps when the
  // phone first saw them.
  assert.equal(Object.keys(out.entry.seen).length, 6)
})

function row(over: Partial<WidgetTodayTask>): WidgetTodayTask {
  return {
    id: 'a.md#0',
    path: 'a.md',
    vaultKey: 'zn://vaults/A',
    vaultName: 'A',
    noteTitle: 'a',
    content: 'x',
    due: null,
    inProgress: false,
    priority: null,
    createdAt: 1,
    line: 0,
    raw: '- [ ] x',
    toggled: '- [x] x',
    ...over
  }
}

test('composeToday gives the same block whichever vault is open', () => {
  const span = {
    todayIso: '2026-11-28',
    tomorrowIso: '2026-11-29',
    from: new Date(2026, 10, 28).getTime(),
    to: new Date(2026, 10, 30).getTime()
  }
  const work = {
    token: 'zn://vaults/Work',
    name: 'Work',
    rows: [
      row({ id: 'w2', vaultKey: 'zn://vaults/Work', path: 'b.md', line: 3, due: '2026-11-30', createdAt: 5 }),
      row({ id: 'w1', vaultKey: 'zn://vaults/Work', path: 'b.md', line: 1, due: '2026-11-30', createdAt: 5 })
    ],
    meetings: [{ key: 'm', title: 'Standup', start: new Date(2026, 10, 28, 9).toISOString(), end: new Date(2026, 10, 28, 10).toISOString(), allDay: false }]
  }
  const home = {
    token: 'zn://icloud-vaults/Home',
    name: 'Home',
    rows: [
      row({ id: 'h1', vaultKey: 'zn://icloud-vaults/Home', due: '2026-11-30', createdAt: 5 }),
      row({ id: 'h2', vaultKey: 'zn://icloud-vaults/Home', due: '2026-11-27', createdAt: 1 })
    ],
    meetings: [{ key: 'm2', title: 'standup', start: new Date(2026, 10, 28, 9).toISOString(), end: new Date(2026, 10, 28, 10).toISOString(), allDay: false }]
  }
  const extra = { ready: true, actionsAck: 7 }
  const workOpen = composeToday([work, home], span, extra)
  const homeOpen = composeToday([home, work], span, extra)
  assert.deepEqual(homeOpen, workOpen)
  // Ties on createdAt break on vault, then path, then line.
  assert.deepEqual(workOpen.tasks.map((t) => t.id), ['h2', 'h1', 'w1', 'w2'])
  assert.deepEqual(workOpen.vaults, ['Home', 'Work'])
  assert.equal(workOpen.taskCount, 4)
  assert.equal(workOpen.overdueCount, 1)
  assert.equal(workOpen.events.length, 1)
})

test('tickNoteBody ticks a line, and rolls a repeating task on as core does', () => {
  const plain = tickNoteBody('# N\n- [ ] a\r\n- [ ] b', { line: 1, seen: '- [ ] a', wanted: '- [x] a', checked: true }, { today: '2026-11-28' })
  assert.deepEqual(plain, { body: '# N\n- [x] a\r\n- [ ] b' })
  const repeat = tickNoteBody(
    '- [ ] water plants due:2026-11-28 @repeat:weekly',
    { line: 0, seen: '- [ ] water plants due:2026-11-28 @repeat:weekly', wanted: '- [x] water plants due:2026-11-28 @repeat:weekly', checked: true },
    { today: '2026-11-28' }
  )
  assert.ok(typeof repeat === 'object')
  const lines = repeat.body.split('\n')
  assert.equal(lines.length, 2)
  assert.match(lines[0]!, /^- \[ \] water plants due:2026-12-05 @repeat:weekly$/)
  assert.match(lines[1]!, /^- \[x\] water plants due:2026-11-28$/)
  assert.equal(
    tickNoteBody('- [x] a', { line: 0, seen: '- [ ] a', wanted: '- [x] a', checked: true }, { today: '2026-11-28' }),
    'unchanged'
  )
})

test('composeToday counts a kept share by its full count', () => {
  const span = { todayIso: '2026-11-28', tomorrowIso: '2026-11-29', from: 0, to: 1 }
  const block = composeToday(
    [
      { token: 'zn://vaults/A', name: 'A', rows: [row({ id: 'a', due: '2026-11-28' })], count: 57, meetings: [] },
      { token: 'zn://vaults/B', name: 'B', rows: [row({ id: 'b', vaultKey: 'zn://vaults/B', due: '2026-11-28' })], meetings: [] }
    ],
    span,
    { ready: true, actionsAck: 0 }
  )
  assert.equal(block.taskCount, 58)
})

test('composeToday drops undated rows a share saved by an older build still holds', () => {
  const span = { todayIso: '2026-12-08', tomorrowIso: '2026-12-09', from: 0, to: 1 }
  const block = composeToday(
    [
      {
        token: 'zn://vaults/A',
        name: 'A',
        rows: [row({ id: 'dated', due: '2026-12-08' }), row({ id: 'undated' })],
        count: 40,
        meetings: []
      }
    ],
    span,
    { ready: true, actionsAck: 0 }
  )
  assert.deepEqual(block.tasks.map((t) => t.id), ['dated'])
  assert.equal(block.taskCount, 1)
})

test("widgetTaskDay: a due date of its own, else the daily note's or Quick Note's date, placed where Home places it", () => {
  const today = '2026-12-10'
  const ctx = { dailyNotes: { enabled: true } }
  assert.equal(widgetTaskDay(task({ due: '2026-12-12' }), today), '2026-12-12')
  // A daily note's date, read by core (inferred) or from the title here.
  assert.equal(widgetTaskDay(task({ due: '2026-12-07', dueInferred: true }), today), '2026-12-07')
  assert.equal(widgetTaskDay(task({ sourcePath: 'inbox/2026-12-07.md', noteTitle: '2026-12-07' }), today, ctx), '2026-12-07')
  assert.equal(widgetTaskDay(task({ sourcePath: 'inbox/2026-12-07.md', noteTitle: '2026-12-07' }), today), null)
  // A Quick Note's day: a date in its title, else when it was made.
  const made = new Date(2026, 11, 9, 23, 0).getTime()
  const quick = { noteFolder: 'quick', sourcePath: 'quick/x.md' }
  assert.equal(widgetTaskDay(task({ ...quick, noteTitle: 'Buy milk' }), today, { ...ctx, noteCreatedAt: made }), '2026-12-09')
  assert.equal(widgetTaskDay(task({ ...quick, noteTitle: 'Quick capture 2026-12-01 0930' }), today, { ...ctx, noteCreatedAt: made }), '2026-12-01')
  assert.equal(widgetTaskDay(task({ ...quick, noteTitle: 'Buy milk', forwarded: true }), today, { ...ctx, noteCreatedAt: made }), null)
  // A meeting note's meeting day, from its name, else when it was made.
  const meeting = { sourcePath: 'inbox/Meetings/2026-12-17 1500 Design review.md', noteTitle: '2026-12-17 1500 Design review' }
  assert.equal(widgetTaskDay(task(meeting), today, { ...ctx, noteCreatedAt: made }), '2026-12-17')
  assert.equal(widgetTaskDay(task({ ...meeting, due: '2026-12-31' }), today, ctx), '2026-12-31')
  assert.equal(widgetTaskDay(task({ sourcePath: 'inbox/Meetings/Q1/Retro.md', noteTitle: 'Retro' }), today, { ...ctx, noteCreatedAt: made }), '2026-12-09')
  assert.equal(widgetTaskDay(task({ sourcePath: 'inbox/Other/2026-12-02 0900 Call.md', noteTitle: '2026-12-02 0900 Call' }), today, { ...ctx, noteCreatedAt: made }), null)
  // No date in any other note, and a planned day alone, stay off.
  assert.equal(widgetTaskDay(task(), today, ctx), null)
  assert.equal(widgetTaskDay(task({ fields: { scheduled: '2026-12-11' } }), today, ctx), null)
  // A planned day places a dated task, as Home does.
  assert.equal(widgetTaskDay(task({ due: '2026-12-20', fields: { scheduled: '2026-12-11' } }), today), '2026-12-11')
})

test('homeRuleTasks shows what is due today or overdue, else what is coming up, never undated', () => {
  const today = '2026-12-09'
  const rows = [
    row({ id: 'later', due: '2026-12-14', createdAt: 1 }),
    row({ id: 'none', due: null, createdAt: 9 }),
    row({ id: 'today', due: today, createdAt: 2 }),
    row({ id: 'late', due: '2026-12-01', createdAt: 3 }),
    row({ id: 'soon', due: '2026-12-10', createdAt: 4 })
  ]
  assert.deepEqual(homeRuleTasks(rows, today).map((r) => r.id), ['late', 'today'])
  const ahead = rows.filter((r) => r.id !== 'today' && r.id !== 'late')
  assert.deepEqual(homeRuleTasks(ahead, today).map((r) => r.id), ['soon', 'later'])
  assert.deepEqual(homeRuleTasks([row({ id: 'none' })], today), [])
})

test('withoutUndated drops rows with no day from a block an older build saved', () => {
  const block = {
    tasks: [row({ id: 'a', due: '2026-12-09' }), row({ id: 'b' })],
    taskCount: 30,
    events: [],
    vaults: ['A'],
    overdueCount: 0,
    ready: true,
    actionsAck: 0
  }
  const kept = withoutUndated(block)!
  assert.deepEqual(kept.tasks.map((t) => t.id), ['a'])
  assert.equal(kept.taskCount, 1)
  const clean = { ...block, tasks: [row({ id: 'a', due: '2026-12-09' })] }
  assert.equal(withoutUndated(clean), clean)
  assert.equal(withoutUndated(null), null)
})
