import assert from 'node:assert/strict'
import { it } from 'node:test'
import { icloudSyncReason } from './icloud-sync-reason.ts'

it('refuses S3 sync for vaults iCloud Drive syncs, and only those', () => {
  assert.equal(icloudSyncReason({ isCloud: false, cloudRootUri: null }, 'iPhone'), null)
  const container = 'file:///private/var/mobile/Library/Mobile%20Documents/iCloud~md~zennotes/Documents/Notes'
  assert.match(icloudSyncReason({ isCloud: true, cloudRootUri: container }, 'iPhone') ?? '', /iCloud Drive.*this iPhone/)
  const drive = 'file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs/Documents/Work'
  assert.notEqual(icloudSyncReason({ isCloud: true, cloudRootUri: drive }, 'iPad'), null)
  const onDevice = 'file:///private/var/mobile/Containers/Shared/AppGroup/X/File%20Provider%20Storage/Notes'
  assert.equal(icloudSyncReason({ isCloud: true, cloudRootUri: onDevice }, 'iPhone'), null)
})
