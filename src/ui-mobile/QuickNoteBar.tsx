/**
 * The Quick Note bar (Kiran, 2026-12-10): above an open note in the Quick
 * folder, a phone gets the three things the Mac's Quick capture window has.
 *
 * - The vault, as a chip. Picking another vault opens it and starts a new
 *   Quick note there; the note on screen stays saved where it is, as the
 *   Mac does with a note that already exists.
 * - Calendar and tasks: the Mac's side view (app-core's QuickSidePanel),
 *   as a sheet, since a phone has no room beside the note. A meeting's
 *   Create note (2026-12-11) makes that meeting's note and opens it.
 * - Add a task: a new empty task under the line you're on (2026-12-12).
 * - Pin: "Start on Quick Note". A phone has no floating window to keep on
 *   top, so pinning means every cold launch opens the latest Quick note
 *   (start-screen.ts 'quick'). Tapping it again goes back to where you left.
 *
 * Phone only, mounted the way the Home vault chip is: into the active
 * pane, under its header, and taken out when the note is not a Quick note.
 */
import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { createPortal } from 'react-dom'
import { getShellSnapshot, subscribeShell, useShellSnapshot } from '@zennotes/app-core/shell'
import { openLocalVault } from '@zennotes/app-core/workspace'
import { Keyboard } from '@capacitor/keyboard'
import { QuickSidePanel, openMeetingNote } from '@zennotes/app-core/calendar'
import { openTask, setTaskChecked } from '@zennotes/app-core/tasks'
import { runAppCommand } from '@zennotes/app-core/commands'
import { runEditorCommand } from '@zennotes/app-core/editor'
import {
  isCurrentVaultEntry,
  listSwitchableVaults,
  type MobileVaultEntry
} from '../bridge/mobile-bridge'
import { getStartScreen, setStartScreen } from './start-screen'
import { reportActionError } from './workspace-context'
import { isPhoneViewport as isPhoneWidth } from '../viewport'

type Sheet = 'none' | 'vaults' | 'side'

function QuickNoteBar(): React.JSX.Element | null {
  const shell = useShellSnapshot()
  const [sheet, setSheet] = useState<Sheet>('none')
  const [pinned, setPinned] = useState(() => getStartScreen() === 'quick')
  if (shell.selectedNote?.folder !== 'quick') return null

  // Same as the app's own sheets: a Quick note is usually open with the
  // keyboard up, and WKWebView leaves it up under a sheet, where it takes
  // the taps meant for the sheet's rows.
  const openSheet = (next: Sheet): void => {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    void Keyboard.hide().catch(() => {})
    setSheet(next)
  }

  const togglePin = (): void => {
    const next = !pinned
    setStartScreen(next ? 'quick' : 'last')
    setPinned(next)
  }

  return (
    <>
      <div className="zn-quick-note-bar" role="toolbar" aria-label="Quick Note">
        <button
          type="button"
          className="zn-quick-note-chip"
          aria-label={`Vault: ${shell.vault?.name ?? 'ZenNotes'}. Start a Quick note in another vault`}
          onClick={() => openSheet('vaults')}
        >
          <span className="zn-truncate">{shell.vault?.name ?? 'ZenNotes'}</span>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <span className="zn-quick-note-bar-spacer" />
        {/* Add a task (Kiran, 2026-12-12): a new empty task under the line
            you're on, with the caret in it. Pressing doesn't take focus from
            the note, so the keyboard stays up. */}
        <button
          type="button"
          className="zn-quick-note-btn"
          aria-label="Add a task"
          data-quick-add-task
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            runEditorCommand('new-task')
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3.5" y="3.5" width="12" height="12" rx="2.5" />
            <path d="m6.5 9.5 2 2 4-4M18.5 14.5v6M15.5 17.5h6" />
          </svg>
        </button>
        <button
          type="button"
          className="zn-quick-note-btn"
          aria-label="Calendar and tasks"
          onClick={() => openSheet('side')}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
            <path d="M3.5 10h17M8 3v4M16 3v4" />
          </svg>
        </button>
        <button
          type="button"
          className={`zn-quick-note-btn${pinned ? ' is-active' : ''}`}
          aria-pressed={pinned}
          aria-label={pinned ? 'Stop starting on Quick Note' : 'Start on Quick Note when the app opens'}
          onClick={togglePin}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6zM12 14v7" />
          </svg>
        </button>
      </div>
      {/* The sheets are fixed to the screen, so they go to <body>: inside the
          pane, a blurred ancestor would pin them to the pane instead. */}
      {sheet === 'vaults' && createPortal(<QuickVaultSheet onClose={() => setSheet('none')} />, document.body)}
      {sheet === 'side' && createPortal(<QuickSideSheet onClose={() => setSheet('none')} />, document.body)}
    </>
  )
}

/**
 * Switch to another vault and start a Quick note there. The new vault
 * restores its own last note once it opens, so the Quick note waits for
 * that (a few seconds at most); starting it sooner lets the restore open
 * over it, and the switch looks like it did nothing.
 */
export async function startQuickNoteInVault(root: string): Promise<void> {
  await openLocalVault(root)
  const settled = (): boolean => getShellSnapshot().workspaceRestored
  if (!settled()) {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(done, VAULT_SETTLE_WAIT_MS)
      const unsub = subscribeShell(() => {
        if (settled()) done()
      })
      function done(): void {
        window.clearTimeout(timer)
        unsub()
        resolve()
      }
    })
  }
  await runAppCommand('note.new.quick')
}

const VAULT_SETTLE_WAIT_MS = 4000

function QuickVaultSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const currentName = useShellSnapshot().vault?.name ?? null
  const [entries, setEntries] = useState<MobileVaultEntry[] | null>(null)
  useEffect(() => {
    void listSwitchableVaults()
      .then(setEntries)
      .catch(() => setEntries([]))
  }, [])

  // The sheet closes before the switch: this bar hides while the vault
  // changes (no Quick note is open then), which would take the sheet with it.
  const pick = (entry: MobileVaultEntry): void => {
    onClose()
    void startQuickNoteInVault(entry.root).catch(reportActionError)
  }

  return (
    <>
      <div className="zn-mobile-sheet-backdrop" onClick={onClose} role="presentation" />
      <div className="zn-mobile-sheet" role="dialog" aria-label="Quick note vault">
        <div className="zn-mobile-sheet-title">New Quick note in</div>
        <div className="zn-mobile-sheet-scroll">
          <p className="zn-mobile-sheet-note">This note stays saved where it is.</p>
          {entries === null && <p className="zn-mobile-sheet-note">Looking for vaults…</p>}
          {entries !== null && (
            <div className="zn-mobile-sheet-group">
              {entries.map((entry) => {
                const current = isCurrentVaultEntry(entry)
                return (
                  <button
                    key={entry.root}
                    type="button"
                    className="zn-mobile-sheet-row"
                    disabled={current}
                    onClick={() => pick(entry)}
                  >
                    <span className="zn-truncate">
                      {(current ? currentName : null) ?? entry.displayName ?? entry.name}
                    </span>
                    {current && <span className="zn-quick-note-check">✓</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function QuickSideSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const vaultRoot = useShellSnapshot().vault?.root ?? null
  return (
    <>
      <div className="zn-mobile-sheet-backdrop" onClick={onClose} role="presentation" />
      <div className="zn-mobile-sheet zn-quick-side-sheet" role="dialog" aria-label="Calendar and tasks">
        <QuickSidePanel
          reloadKey={vaultRoot}
          onOpenTask={(task) => {
            onClose()
            void openTask(task.id).catch(reportActionError)
          }}
          onToggleTask={async (task) => {
            await setTaskChecked(task.id, task.rawText, true).catch(reportActionError)
          }}
          onOpenMeeting={async (meeting) => {
            // Opens the meeting's note, making it first if there is none.
            const opened = await openMeetingNote(meeting).catch((err: unknown) => {
              reportActionError(err)
              return false
            })
            if (opened) onClose()
          }}
        />
      </div>
    </>
  )
}

/** Mount the bar under the active pane's header while a Quick note is open. */
export function useQuickNoteBar(): void {
  useEffect(() => {
    if (!isPhoneWidth()) return
    const container = document.createElement('div')
    container.className = 'zn-quick-note-host'
    const root = ReactDOM.createRoot(container)
    root.render(<QuickNoteBar />)
    let raf = 0
    const sync = (): void => {
      const header = document.querySelector<HTMLElement>(
        '.zn-app-shell section[data-active-pane="true"] header.glass-header'
      )
      const quick = getShellSnapshot().selectedNote?.folder === 'quick'
      if (!header || !quick) {
        if (container.parentElement) container.remove()
        return
      }
      if (container.previousElementSibling !== header) header.insertAdjacentElement('afterend', container)
    }
    const schedule = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(sync)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true })
    const unsub = subscribeShell(schedule)
    schedule()
    return () => {
      observer.disconnect()
      unsub()
      cancelAnimationFrame(raf)
      root.unmount()
      container.remove()
    }
  }, [])
}
