/**
 * Background App Refresh: iOS wakes Zotly now and then while it is away
 * (ios/App/App/BackgroundRefresh.swift), and each wake brings the Home
 * Screen widgets up to date without opening the app:
 *
 * 1. the widgets' logged task taps are written to their notes,
 * 2. the open vault syncs (S3, Google Drive or ZenNotes Cloud, whichever it
 *    uses), when Settings → Cloud → Sync in the background is on,
 * 3. the widget snapshot is published at once, and the native side reloads
 *    every widget.
 *
 * iOS picks when a wake runs, from how the phone is used; it can be many
 * minutes or hours apart, and none run while Background App Refresh is off
 * for the app or in Low Power Mode. A wake gets about 30 seconds. When iOS
 * ends it first, the Cloud requests stop as they do when leaving the app,
 * so the sync engine sees a dropped connection, never deletes, and the next
 * wake or the next open finishes the sync.
 *
 * A wake may find the page already running (the app was suspended) or boot
 * it for the wake with no window; either way this listens once the widgets
 * publisher is installed, and the native side holds the wake until then.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface RefreshEvent {
  id: string
  /** When iOS started the wake, in ms since the epoch. */
  at: number
  /** The app was on screen when the wake started. */
  appActive: boolean
}

export interface BackgroundRefreshPlugin {
  done(options: { id: string; success: boolean }): Promise<void>
  addListener(event: 'refresh', listener: (event: RefreshEvent) => void): Promise<PluginListenerHandle>
  addListener(event: 'expired', listener: (event: { id: string }) => void): Promise<PluginListenerHandle>
}

/** What a wake does, from the modules that own each part (main.tsx). */
export interface BackgroundRefreshSteps {
  /** The open vault's note index is ready. */
  vaultReady(): boolean
  applyWidgetActions(): Promise<void>
  /** One sync of the open vault; resolves true when it ran to the end. */
  sync(appActive: boolean): Promise<boolean>
  publishWidgets(): Promise<void>
  /** iOS ended the wake's time. */
  stopIfAway(): void
}

/** A page booted for the wake needs time to open the vault first. */
const VAULT_WAIT_MS = 12_000
/** The native side can hold a wake that the page never took (the page was
 *  suspended before it listened). One that old is over: iOS ended it. */
const STALE_WAKE_MS = 60_000

let plugin: BackgroundRefreshPlugin | null = null
let installed = false
let running: Promise<void> | null = null
const expired = new Set<string>()

function native(): BackgroundRefreshPlugin {
  plugin ??= registerPlugin<BackgroundRefreshPlugin>('ZenBackgroundRefresh')
  return plugin
}

export function installBackgroundRefresh(steps: BackgroundRefreshSteps): void {
  if (installed) return
  installed = true
  void native()
    .addListener('expired', ({ id }) => {
      expired.add(id)
      steps.stopIfAway()
    })
    .catch(() => {})
  void native()
    .addListener('refresh', (event) => {
      void handleWake(steps, event)
    })
    .catch(() => {})
}

/** Settles once the wake in progress has ended (tests). */
export function backgroundRefreshSettled(): Promise<void> {
  return running ?? Promise.resolve()
}

async function handleWake(steps: BackgroundRefreshSteps, event: RefreshEvent): Promise<void> {
  // iOS runs one wake at a time; a second one waits for the first.
  while (running) await running
  if (Date.now() - event.at > STALE_WAKE_MS) {
    await native().done({ id: event.id, success: false }).catch(() => {})
    return
  }
  running = runWake(steps, event).finally(() => {
    running = null
  })
  await running
}

async function runWake(steps: BackgroundRefreshSteps, event: RefreshEvent): Promise<void> {
  let success = false
  try {
    if (await waitFor(steps.vaultReady, VAULT_WAIT_MS)) {
      if (!expired.has(event.id)) await steps.applyWidgetActions().catch(() => {})
      if (!expired.has(event.id)) await steps.sync(event.appActive)
      if (!expired.has(event.id)) await steps.publishWidgets()
      success = !expired.has(event.id)
    }
  } catch (error) {
    console.warn('Background refresh did not finish', error)
  } finally {
    if (!expired.has(event.id)) await native().done({ id: event.id, success }).catch(() => {})
    expired.delete(event.id)
  }
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return true
}
