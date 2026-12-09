import SwiftUI
import WidgetKit

/// The ZenNotes widget gallery: capture (New Note), one note kept in view
/// (Pinned Note), pick up where you left off (Recent Notes), every vault's
/// open tasks and the day's events (Today), and the month with its tasks to
/// tick (Calendar), plus the Quick Note control for Control Center
/// (iOS 18). The widgets render from
/// the snapshot the app publishes into the App Group (WidgetSnapshot.swift)
/// — the extension never touches the vault — and every tap is a
/// `zennotes://` link the shell resolves (src/ui-mobile/deep-links.ts).
@main
struct ZenWidgetsBundle: WidgetBundle {
    var body: some Widget {
        NewNoteWidget()
        PinnedNoteWidget()
        RecentNotesWidget()
        TasksWidget()
        CalendarWidget()
        if #available(iOS 18.0, *) {
            QuickNoteControl()
        }
    }
}
