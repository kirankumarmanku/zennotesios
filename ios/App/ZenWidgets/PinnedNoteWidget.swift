import SwiftUI
import WidgetKit

/// One note kept on the Home Screen: the note pinned from the app (long-press
/// a note, or the ••• sheet in it, then "Pin to widget"), its title and the
/// start of its text. Carried over from Zotly's own Note widget. A tap opens
/// the note; on the medium and large sizes the + starts a new one. Like the
/// other widgets it renders only from the snapshot the app publishes, so the
/// preview is as fresh as the app's last publish.
struct PinnedNoteEntry: TimelineEntry {
    let date: Date
    let note: WidgetPinnedNote?
    /// False before the app has published anything at all.
    let hasSnapshot: Bool
    let vaultName: String?
    let palette: WidgetPalette
}

struct PinnedNoteProvider: TimelineProvider {
    /// The "edited 3h ago" line drifts with no app activity, so the same
    /// snapshot is re-rendered a few times; a real change reloads from the app.
    private static let refreshOffsetsMinutes: [Double] = [0, 15, 60, 240, 720]

    func placeholder(in context: Context) -> PinnedNoteEntry {
        let sample = WidgetSnapshotStore.sample()
        return PinnedNoteEntry(date: Date(), note: sample.pinnedNote, hasSnapshot: true,
                               vaultName: sample.vaultName, palette: .fallback)
    }

    func getSnapshot(in context: Context, completion: @escaping (PinnedNoteEntry) -> Void) {
        let real = WidgetSnapshotStore.load()
        // The gallery should show a note, not the empty state.
        let snapshot = (context.isPreview && real?.pinnedNote == nil) ? WidgetSnapshotStore.sample() : real
        completion(entry(snapshot, palette: WidgetPalette(theme: real?.theme), at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PinnedNoteEntry>) -> Void) {
        let now = Date()
        let snapshot = WidgetSnapshotStore.load()
        let palette = WidgetPalette(theme: snapshot?.theme)
        let entries = Self.refreshOffsetsMinutes.map { offset in
            entry(snapshot, palette: palette, at: now.addingTimeInterval(offset * 60))
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }

    private func entry(_ snapshot: WidgetSnapshot?, palette: WidgetPalette, at date: Date) -> PinnedNoteEntry {
        PinnedNoteEntry(date: date, note: snapshot?.pinnedNote, hasSnapshot: snapshot != nil,
                        vaultName: snapshot?.vaultName, palette: palette)
    }
}

struct PinnedNoteWidget: Widget {
    static let kind = "com.kirankumarmanku.zotly.pinned-note"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: PinnedNoteProvider()) { entry in
            PinnedNoteWidgetView(entry: entry)
        }
        .configurationDisplayName("Pinned Note")
        .description("Keep one note on your Home Screen. Pin it from the note's menu in the app.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct PinnedNoteWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: PinnedNoteEntry

    private var isSmall: Bool { family == .systemSmall }
    private var previewLines: Int {
        switch family {
        case .systemSmall: return 5
        case .systemMedium: return 4
        default: return 16
        }
    }

    var body: some View {
        let p = entry.palette
        VStack(alignment: .leading, spacing: 6) {
            header(p)
            if let note = entry.note {
                Text(note.preview.isEmpty ? "Empty note" : note.preview)
                    .font(.system(size: isSmall ? 12 : 13))
                    .foregroundColor(note.preview.isEmpty ? p.muted : p.fg2)
                    .lineLimit(previewLines)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                if !isSmall {
                    Text("Edited \(WidgetFormat.timeAgo(note.updatedDate, now: entry.date))")
                        .font(.system(size: 11))
                        .foregroundColor(p.muted)
                        .lineLimit(1)
                }
            } else {
                emptyState(p)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .zenWidgetBackground(p.bg)
        .widgetURL(entry.note.map { ZenLinks.open($0.path) } ?? ZenLinks.home)
    }

    private func header(_ p: WidgetPalette) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "pin.fill")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(p.accent)
            Text(entry.note?.title ?? "Pinned Note")
                .font(.system(size: isSmall ? 14 : 15, weight: .semibold))
                .foregroundColor(p.fg)
                .lineLimit(isSmall ? 2 : 1)
            Spacer(minLength: 6)
            // A small widget is one tap target (widgetURL); Link needs medium+.
            if !isSmall {
                Link(destination: ZenLinks.newNote) {
                    ZStack {
                        Circle().fill(p.accent.opacity(0.18))
                        Image(systemName: "plus")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundColor(p.accent)
                    }
                    .frame(width: 24, height: 24)
                }
                .accessibilityLabel("New note")
            }
        }
    }

    private func emptyState(_ p: WidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Spacer(minLength: 0)
            Text(entry.hasSnapshot ? "No note pinned" : "Open the app once")
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(p.fg)
            Text(entry.hasSnapshot
                 ? "Long-press a note in the app, then Pin to widget."
                 : "The widget fills in from your vault.")
                .font(.system(size: 12))
                .foregroundColor(p.muted)
                .lineLimit(3)
            Spacer(minLength: 0)
        }
    }
}
