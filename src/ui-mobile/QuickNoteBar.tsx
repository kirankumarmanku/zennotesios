/**
 * The Quick Note bar (Kiran, 2026-12-10): above an open note in the Quick
 * folder, a phone gets the three things the Mac's Quick capture window has.
 *
 * - The vault, as a chip. Picking another vault opens it and starts a new
 *   Quick note there; the note on screen stays saved where it is, as the
 *   Mac does with a note that already exists.
 * - Calendar and tasks: the Mac's side view (app-core's QuickSidePanel),
 *   as a sheet, since a phone has no room beside the note.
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
import { useWorkspaceSnapshot, openLocalVault } from '@zennotes/app-core/workspace'
import { QuickSidePanel } from '@zennotes/app-core/calendar'
import { openTask, setTaskChecked } from '@zennotes/app-core/tasks'
import { runAppCommand } from '@zennotes/app-core/commands'
import {
  currentExternalVaultRoot,
  currentVaultFolderName,
  listSwitchableVaults,
  type MobileVaultEntry
} from '../bridge/mobile-bridge'
import { getStoragePref } from '../bridge/icloud'
import { getStartScreen, setStartScreen } from './start-screen'
import { reportActionError } from './workspace-context'
import { isPhoneViewport as isPhoneWidth } from '../viewport'

type Sheet = 'none' | 'vaults' | 'side'

function QuickNoteBar(): React.JSX.Element | null {
  const shell = useShellSnapshot()
  const [sheet, setSheet] = useState<Sheet>('none')
  const [pinned, setPinned] = useState(() => getStartScreen() === 'quick')
  if (shell.selectedNote?.folder !== 'quick') return null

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
          onClick={() => setSheet('vaults')}
        >
          <span className="zn-truncate">{shell.vault?.name ?? 'ZenNotes'}</span>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <span className="zn-quick-note-bar-spacer" />
        <button
          type="button"
          className="zn-quick-note-btn"
          aria-label="Calendar and tasks"
          onClick={() => setSheet('side')}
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

function QuickVaultSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { mode } = useWorkspaceSnapshot()
  const currentName = useShellSnapshot().vault?.name ?? null
  const [entries, setEntries] = useState<MobileVaultEntry[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void listSwitchableVaults()
      .then(setEntries)
      .catch(() => setEntries([]))
  }, [])
  const tier = mode === 'remote' ? 'remote' : getStoragePref()
  const folder = currentVaultFolderName()
  const isCurrent = (e: MobileVaultEntry): boolean =>
    tier === e.tier && e.name === folder && (e.tier !== 'external' || e.root === currentExternalVaultRoot())

  const pick = (entry: MobileVaultEntry): void => {
    setBusy(true)
    setError('')
    void openLocalVault(entry.root)
      .then(() => runAppCommand('note.new.quick'))
      .then(() => onClose())
      .catch((err: unknown) => {
        setError(String((err as Error)?.message ?? err))
        setBusy(false)
      })
  }

  return (
    <>
      <div className="zn-mobile-sheet-backdrop" onClick={onClose} role="presentation" />
      <div className="zn-mobile-sheet" role="dialog" aria-label="Quick note vault">
        <div className="zn-mobile-sheet-title">New Quick note in</div>
        <div className="zn-mobile-sheet-scroll">
          <p className="zn-mobile-sheet-note">This note stays saved where it is.</p>
          {busy && <p className="zn-mobile-sheet-note">Opening…</p>}
          {error && <p className="zn-mobile-sheet-note zn-danger">{error}</p>}
          {entries === null && <p className="zn-mobile-sheet-note">Looking for vaults…</p>}
          {entries !== null && !busy && (
            <div className="zn-mobile-sheet-group">
              {entries.map((entry) => {
                const current = isCurrent(entry)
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
