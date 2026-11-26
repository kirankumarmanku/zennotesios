/**
 * The iPhone's own calendars for meeting notes, read through
 * DeviceCalendarsPlugin (EventKit). Read-only: the plugin lists calendars
 * and reads events, and has no way to add, change or answer one.
 *
 * The portable vault layer decides which calendars a vault shows; this file
 * only turns the plugin's answers into the shapes it reads, so a missing or
 * odd field from native code never reaches a note.
 */
import { registerPlugin } from '@capacitor/core'
import type {
  CalendarPerson,
  DeviceCalendarAccess,
  DeviceCalendarEvent,
  DeviceCalendarInfo,
  DeviceCalendarsHost
} from '@zennotes/bridge-contract/calendar'

interface DeviceCalendarsPlugin {
  access(): Promise<{ access: string }>
  requestAccess(): Promise<{ access: string }>
  calendars(): Promise<{ calendars: unknown[] }>
  events(options: { fromIso: string; toIso: string; calendarIds: string[] }): Promise<{ events: unknown[] }>
  openSettings(): Promise<void>
}

const ACCESS: readonly DeviceCalendarAccess[] = [
  'unsupported',
  'not-determined',
  'granted',
  'denied',
  'restricted',
  'write-only'
]

function accessFrom(value: unknown): DeviceCalendarAccess {
  return ACCESS.includes(value as DeviceCalendarAccess) ? (value as DeviceCalendarAccess) : 'unsupported'
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function personFrom(value: unknown): CalendarPerson | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const person = { name: text(raw.name), email: text(raw.email) }
  return person.name || person.email ? person : null
}

export function calendarFrom(value: unknown): DeviceCalendarInfo | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = text(raw.id)
  if (!id) return null
  return { id, name: text(raw.name) ?? 'Untitled calendar', account: text(raw.account), color: text(raw.color) }
}

export function eventFrom(value: unknown): DeviceCalendarEvent | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const calendarId = text(raw.calendarId)
  const uid = text(raw.uid)
  const key = text(raw.key)
  const start = text(raw.start)
  const end = text(raw.end)
  if (!calendarId || !uid || !key || !start || !end) return null
  return {
    calendarId,
    uid,
    key,
    title: text(raw.title) ?? 'Untitled event',
    start,
    end,
    allDay: raw.allDay === true,
    location: text(raw.location),
    description: text(raw.description),
    url: text(raw.url),
    organizer: personFrom(raw.organizer),
    attendees: Array.isArray(raw.attendees)
      ? raw.attendees.map(personFrom).filter((person): person is CalendarPerson => person !== null)
      : [],
    recurring: raw.recurring === true
  }
}

/** The host's device calendars over a plugin (the real one, or a test's). */
export function createDeviceCalendars(plugin: DeviceCalendarsPlugin): DeviceCalendarsHost {
  return {
    async access() {
      return accessFrom((await plugin.access()).access)
    },
    async requestAccess() {
      return accessFrom((await plugin.requestAccess()).access)
    },
    async calendars() {
      const { calendars } = await plugin.calendars()
      return (Array.isArray(calendars) ? calendars : [])
        .map(calendarFrom)
        .filter((calendar): calendar is DeviceCalendarInfo => calendar !== null)
    },
    async events(options) {
      if (!options.calendarIds.length) return []
      const { events } = await plugin.events(options)
      return (Array.isArray(events) ? events : [])
        .map(eventFrom)
        .filter((event): event is DeviceCalendarEvent => event !== null)
    },
    async openSettings() {
      await plugin.openSettings()
    }
  }
}

export const deviceCalendars: DeviceCalendarsHost = createDeviceCalendars(
  registerPlugin<DeviceCalendarsPlugin>('DeviceCalendars')
)
