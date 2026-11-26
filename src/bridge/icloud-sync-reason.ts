/**
 * Why a vault already syncs through iCloud Drive, or null, for S3 sync's
 * refusal (HostVaults.syncsElsewhere). Two syncs on one folder would each read
 * the other's writes as edits. iCloud vaults live under the ubiquity
 * container (`Mobile Documents/iCloud~md~zennotes`) or in iCloud Drive's own
 * Documents (`Mobile Documents/com~apple~CloudDocs`); on-device vaults and
 * Files-app folders from other providers can sync with S3.
 */
export function icloudSyncReason(
  fs: object,
  device: string
): string | null {
  // The vault's NativeFs; read by shape, since the host hands any vault here.
  const native = fs as { readonly isCloud?: unknown; readonly cloudRootUri?: unknown }
  if (native.isCloud !== true || typeof native.cloudRootUri !== 'string') return null
  let uri = native.cloudRootUri
  try {
    uri = decodeURIComponent(uri)
  } catch {
    // Keep the raw URI: the marker below has no escapes in it.
  }
  if (!uri.includes('Mobile Documents/')) return null
  return `This vault is in iCloud Drive, which already syncs it. To sync it with S3, move it to this ${device} first.`
}
