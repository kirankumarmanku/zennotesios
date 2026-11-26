/**
 * Which note the Pinned Note widget shows (ios/App/ZenWidgets/
 * PinnedNoteWidget.swift), set from the note's menus: "Pin to widget" on the
 * long-press sheet (note-actions.tsx) and the ••• sheet in an open note
 * (MobileShell.tsx). One note per vault; pinning another note replaces it,
 * pinning the same one again takes it off. This is separate from the
 * drawer's Pin (pins.ts), which orders lists.
 *
 * Kept in Capacitor Preferences, like pins.ts and for the same reasons (not
 * localStorage, which the WebView may evict; not app-core's prefs blob,
 * whose normalizer drops keys it does not know). widgets.ts reads it when it
 * builds the snapshot. A pin whose note is gone (deleted, renamed, moved to
 * Trash) shows the widget's empty state until another note is pinned.
 */
import { useSyncExternalStore } from 'react'
import { Preferences } from '@capacitor/preferences'
import { parseWidgetPinFile, toggledWidgetPin, withWidgetPin, type WidgetPinFile } from './widget-pin-file'

const STORE_KEY = 'zn-mobile-widget-note-v1'

let file: WidgetPinFile = {}
let loaded = false
/** Bumped on every local change, so a load that lands after one keeps it. */
let localEdits = 0
const subscribers = new Set<() => void>()

function notify(): void {
  for (const cb of subscribers) cb()
}

/** Load once at shell mount; later calls are no-ops. */
export async function loadWidgetPin(): Promise<void> {
  if (loaded) return
  loaded = true
  const editsBefore = localEdits
  try {
    const disk = parseWidgetPinFile((await Preferences.get({ key: STORE_KEY })).value)
    // A pin made while the read was in flight is newer than the disk copy.
    file = localEdits === editsBefore ? disk : { ...disk, ...file }
    notify()
  } catch {
    // Unreadable state is not worth surfacing; the widget shows its empty state.
  }
}

function save(next: WidgetPinFile): void {
  file = next
  localEdits += 1
  void Preferences.set({ key: STORE_KEY, value: JSON.stringify(file) }).catch(() => {})
  notify()
}

export function getWidgetNote(vaultKey: string | null): string | null {
  return vaultKey ? (file[vaultKey] ?? null) : null
}

export function isWidgetNote(vaultKey: string | null, path: string): boolean {
  return getWidgetNote(vaultKey) === path
}

/** Pin `path` to the widget, or take it off when it is the one there. */
export function toggleWidgetNote(vaultKey: string, path: string): void {
  save(toggledWidgetPin(file, vaultKey, path))
}

export function clearWidgetNote(vaultKey: string): void {
  if (file[vaultKey] === undefined) return
  save(withWidgetPin(file, vaultKey, null))
}

/** Plain subscription for code outside React (the widget publisher). */
export function subscribeWidgetNote(cb: () => void): () => void {
  subscribers.add(cb)
  return () => {
    subscribers.delete(cb)
  }
}

/** Reactive: the vault's widget note path, or null. */
export function useWidgetNote(vaultKey: string | null): string | null {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
    () => getWidgetNote(vaultKey)
  )
}
