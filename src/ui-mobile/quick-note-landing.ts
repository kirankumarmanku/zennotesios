/** The latest Quick note, for a cold launch with Start on Quick Note on.
 *  Null when the vault has none yet: the caller starts one. */
export function latestQuickNotePath(
  notes: ReadonlyArray<{ path: string; folder: string; updatedAt: number }>
): string | null {
  let best: { path: string; updatedAt: number } | null = null
  for (const note of notes) {
    if (note.folder !== 'quick') continue
    if (!best || note.updatedAt > best.updatedAt) best = note
  }
  return best?.path ?? null
}
