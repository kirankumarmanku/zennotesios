import assert from 'node:assert/strict'
import { it } from 'node:test'
import { loadMobileModule } from '../../tooling/load-mobile-module.ts'

interface Harness {
  api: Record<string, any>
  calls: string[]
  wake(event?: Partial<{ id: string; at: number; appActive: boolean }>): void
  expire(id: string): void
}

async function load(): Promise<Harness> {
  const calls: string[] = []
  const listeners = new Map<string, (event: any) => void>()
  const plugin = {
    done: async ({ id, success }: { id: string; success: boolean }) => void calls.push(`done:${id}:${success}`),
    addListener: async (event: string, listener: (event: any) => void) => {
      listeners.set(event, listener)
      return { remove: async () => {} }
    }
  }
  const api = await loadMobileModule('./src/bridge/background-refresh.ts', {
    '@capacitor/core': { registerPlugin: () => plugin }
  })
  return {
    api,
    calls,
    wake: (event = {}) => listeners.get('refresh')?.({ id: 'a', at: Date.now(), appActive: false, ...event }),
    expire: (id) => listeners.get('expired')?.({ id })
  }
}

function steps(harness: Harness, options: { ready?: () => boolean; sync?: () => Promise<boolean> } = {}) {
  return {
    vaultReady: options.ready ?? (() => true),
    applyWidgetActions: async () => void harness.calls.push('actions'),
    sync: options.sync ?? (async (appActive: boolean) => {
      harness.calls.push(`sync:${appActive}`)
      return true
    }),
    publishWidgets: async () => void harness.calls.push('publish'),
    stopIfAway: () => void harness.calls.push('stop')
  }
}

async function settle(harness: Harness): Promise<void> {
  // The wake starts on the listener's turn; wait for it to begin, then end.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await harness.api.backgroundRefreshSettled()
}

it('applies widget taps, syncs, publishes the widgets, then ends the wake', async () => {
  const harness = await load()
  harness.api.installBackgroundRefresh(steps(harness))
  harness.wake()
  await settle(harness)
  assert.deepEqual(harness.calls, ['actions', 'sync:false', 'publish', 'done:a:true'])
})

it('still republishes the widgets when the vault does not sync', async () => {
  const harness = await load()
  harness.api.installBackgroundRefresh(steps(harness, {
    sync: async () => {
      harness.calls.push('sync')
      return false
    }
  }))
  harness.wake()
  await settle(harness)
  assert.deepEqual(harness.calls, ['actions', 'sync', 'publish', 'done:a:true'])
})

it('waits for a page booted for the wake to open its vault', async () => {
  const harness = await load()
  let ready = false
  setTimeout(() => { ready = true }, 300)
  harness.api.installBackgroundRefresh(steps(harness, { ready: () => ready }))
  harness.wake()
  await settle(harness)
  assert.deepEqual(harness.calls, ['actions', 'sync:false', 'publish', 'done:a:true'])
})

it('stops requests when iOS ends the wake, and leaves the rest undone', async () => {
  const harness = await load()
  harness.api.installBackgroundRefresh(steps(harness, {
    sync: async () => {
      harness.calls.push('sync')
      harness.expire('a')
      return false
    }
  }))
  harness.wake()
  await settle(harness)
  // The native side ended the task itself; nothing is published or reported.
  assert.deepEqual(harness.calls, ['actions', 'sync', 'stop'])
})

it('ends a wake held so long that iOS has already ended it, without syncing', async () => {
  const harness = await load()
  harness.api.installBackgroundRefresh(steps(harness))
  harness.wake({ id: 'old', at: Date.now() - 5 * 60_000 })
  await settle(harness)
  assert.deepEqual(harness.calls, ['done:old:false'])
})
