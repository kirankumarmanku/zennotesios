/**
 * The saved form of the Pinned Note widget's choice (widget-pin.ts keeps it
 * in Capacitor Preferences): one vault-relative note path per vault, keyed
 * by the bridge's stable vault identity (activeVaultStateKey), the same key
 * the drawer pins use. Pure, so node --test covers it.
 */
export type WidgetPinFile = Readonly<Record<string, string>>

/** Unreadable or foreign entries are dropped, never thrown on. */
export function parseWidgetPinFile(raw: string | null | undefined): WidgetPinFile {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const out: Record<string, string> = {}
  for (const [vault, path] of Object.entries(parsed)) {
    if (typeof path === 'string' && path !== '') out[vault] = path
  }
  return out
}

/** A new file with the vault's widget note set to `path`, or cleared. */
export function withWidgetPin(file: WidgetPinFile, vaultKey: string, path: string | null): WidgetPinFile {
  const { [vaultKey]: _old, ...rest } = file
  return path ? { ...rest, [vaultKey]: path } : rest
}

/**
 * Pinning the note that is already on the widget takes it off; pinning any
 * other note replaces it. One note per vault, like Zotly's Note widget.
 */
export function toggledWidgetPin(file: WidgetPinFile, vaultKey: string, path: string): WidgetPinFile {
  return withWidgetPin(file, vaultKey, file[vaultKey] === path ? null : path)
}

