import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadMobileModule } from '../../tooling/load-mobile-module.ts'

// The real device-calendars.ts over a stand-in for DeviceCalendarsPlugin:
// what EventKit's side hands back is checked before the vault layer sees it.
const { createDeviceCalendars } = await loadMobileModule('./src/bridge/device-calendars.ts')

function plugin(overrides: Record<string, unknown> = {}) {
  const asked: unknown[] = []
  return {
    asked,
    access: async () => ({ access: 'granted' }),
    requestAccess: async () => ({ access: 'granted' }),
    calendars: async () => ({
      calendars: [
        { id: 'ek-1', name: 'Home', account: 'iCloud', color: '#34c759' },
        { name: 'no id' },
        { id: 'ek-2', name: '' }
      ]
    }),
    events: async (options: unknown) => {
      asked.push(options)
      return {
        events: [
          {
            calendarId: 'ek-1', uid: 'u1', key: 'u1', title: 'Dinner', start: '2026-11-26T02:00:00.000Z',
            end: '2026-11-26T03:00:00.000Z', allDay: false, recurring: false,
            attendees: [{ name: 'Sam', email: 'sam@example.com' }, {}],
            organizer: { email: 'host@example.com' }, location: 'Home'
          },
          { calendarId: 'ek-1', title: 'missing keys' }
        ]
      }
    },
    openSettings: async () => {},
    ...overrides
  }
}

test('lists calendars and drops entries without an id', async () => {
  const calendars = createDeviceCalendars(plugin())
  assert.deepEqual(await calendars.calendars(), [
    { id: 'ek-1', name: 'Home', account: 'iCloud', color: '#34c759' },
    { id: 'ek-2', name: 'Untitled calendar', account: null, color: null }
  ])
})

test('reads events only for the asked calendars and fills every field', async () => {
  const native = plugin()
  const calendars = createDeviceCalendars(native)
  const events = await calendars.events({ fromIso: 'a', toIso: 'b', calendarIds: ['ek-1'] })
  assert.deepEqual(native.asked, [{ fromIso: 'a', toIso: 'b', calendarIds: ['ek-1'] }])
  assert.deepEqual(events, [
    {
      calendarId: 'ek-1', uid: 'u1', key: 'u1', title: 'Dinner', start: '2026-11-26T02:00:00.000Z',
      end: '2026-11-26T03:00:00.000Z', allDay: false, location: 'Home', description: null, url: null,
      organizer: { name: null, email: 'host@example.com' },
      attendees: [{ name: 'Sam', email: 'sam@example.com' }], recurring: false
    }
  ])
})

test('asks native code for nothing when no calendar is chosen', async () => {
  const native = plugin()
  assert.deepEqual(await createDeviceCalendars(native).events({ fromIso: 'a', toIso: 'b', calendarIds: [] }), [])
  assert.deepEqual(native.asked, [])
})

test('reads an unknown access word as unsupported', async () => {
  const calendars = createDeviceCalendars(plugin({ access: async () => ({ access: 'weird' }) }))
  assert.equal(await calendars.access(), 'unsupported')
  assert.equal(await createDeviceCalendars(plugin({ access: async () => ({ access: 'write-only' }) })).access(), 'write-only')
})
