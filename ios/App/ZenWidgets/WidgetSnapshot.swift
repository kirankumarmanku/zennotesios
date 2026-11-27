import Foundation

/// Mirror of src/bridge/widget-snapshot.ts — the app is the writer. Every
/// field a later shell might add or drop decodes as optional, so an older
/// extension never fails on a newer snapshot (and vice versa).
struct WidgetThemeData: Decodable {
    var mode: String?
    var bg: String?
    var bg1: String?
    var bg2: String?
    var fg: String?
    var fg2: String?
    var muted: String?
    var accent: String?
    var red: String?
}

struct WidgetNote: Decodable, Identifiable {
    var id: String { path }
    let path: String
    let title: String
    let folder: String?
    /// ms since epoch.
    let updatedAt: Double
    let pinned: Bool

    var updatedDate: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

/// The one note pinned to the Pinned Note widget (the note sheet's "Pin to
/// widget"), with a plain-text preview of its body the app cut for it
/// (src/bridge/widget-snapshot.ts, notePreview).
struct WidgetPinnedNote: Decodable {
    let path: String
    let title: String
    let folder: String?
    /// ms since epoch.
    let updatedAt: Double
    let preview: String

    var updatedDate: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

struct WidgetTask: Decodable, Identifiable {
    let id: String
    let path: String
    let noteTitle: String
    let content: String
    /// ISO YYYY-MM-DD; nil for an undated task.
    let due: String?
    let overdue: Bool
    let inProgress: Bool
    let priority: String?
}

struct WidgetTaskCounts: Decodable {
    let today: Int
    let overdue: Int
}

/// One open task on the Today widget (src/bridge/widget-today.ts), from
/// whichever vault on the phone it is in.
struct WidgetTodayTask: Decodable {
    let id: String
    let path: String
    /// The vault's switcher token: what a tick is logged against and what a
    /// tap opens first when another vault is open.
    let vaultKey: String
    let vaultName: String?
    let noteTitle: String
    let content: String
    /// ISO YYYY-MM-DD; nil for an undated task.
    let due: String?
    let inProgress: Bool?
    let priority: String?
    /// ms since epoch: when the task was written, as near as the app knows.
    let createdAt: Double
    let line: Int
    let raw: String
    /// The line ticked; nil when the widget may not tick this task.
    let toggled: String?

    /// Unique across vaults (two vaults can hold the same path).
    var rowID: String { "\(vaultKey)\n\(id)" }
}

struct WidgetTodayEvent: Decodable {
    let key: String
    let title: String
    /// ms since epoch; an all-day event spans local midnights.
    let start: Double
    let end: Double
    let allDay: Bool
    let vaultName: String?

    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var endDate: Date { Date(timeIntervalSince1970: end / 1000) }
}

/// The Today widget's block: open tasks from every vault, then today's and
/// tomorrow's events (the widget orders and trims them at render time).
struct WidgetTodayData: Decodable {
    let tasks: [WidgetTodayTask]
    let taskCount: Int?
    let events: [WidgetTodayEvent]?
    let vaults: [String]?
    let overdueCount: Int?
    let ready: Bool?
    let actionsAck: Double?
}

struct WidgetSnapshot: Decodable {
    let version: Int
    /// ms since epoch.
    let generatedAt: Double
    let vaultName: String?
    let theme: WidgetThemeData?
    let notes: [WidgetNote]
    let tasks: [WidgetTask]
    let taskCounts: WidgetTaskCounts?
    let tasksReady: Bool?
    /// The Calendar widget's block (src/bridge/widget-calendar.ts), nil from
    /// a shell that predates it.
    let calendar: WidgetCalendarData?
    /// The Pinned Note widget's note; nil when none is pinned, the pinned
    /// note is gone, or the shell predates the widget.
    let pinnedNote: WidgetPinnedNote?
    /// The Today widget's block; nil from a shell that predates it.
    let today: WidgetTodayData?

    var generatedDate: Date { Date(timeIntervalSince1970: generatedAt / 1000) }
    var todayCount: Int { taskCounts?.today ?? tasks.count }
    var overdueCount: Int { taskCounts?.overdue ?? tasks.filter { $0.overdue }.count }
}

/// A day's (or week's) note on the calendar grid: word-count dots and its
/// own open tasks (the panel's corner mark).
struct WidgetCalendarMark: Decodable {
    let dots: Int
    let faint: Bool
    let openTasks: Int
}

struct WidgetCalendarTask: Decodable, Identifiable {
    let id: String
    let path: String
    let noteTitle: String
    let content: String
    let inProgress: Bool?
    /// Written in that day's own daily note; the panel leaves its title off.
    let inDailyNote: Bool?
    let line: Int
    let raw: String
    let toggled: String?
}

struct WidgetCalendarDay: Decodable {
    let total: Int
    let tasks: [WidgetCalendarTask]
}

/// The Calendar sheet's grid marks and week agenda for the months around
/// the day the app published (app-core's getCalendarWidgetData).
struct WidgetCalendarData: Decodable {
    let todayIso: String?
    /// 0 = Sunday … 6 = Saturday.
    let weekStart: Int?
    let showWeekNumbers: Bool?
    let dailyEnabled: Bool?
    let weeklyEnabled: Bool?
    let from: String
    let to: String
    let days: [String: WidgetCalendarMark]?
    let weeks: [String: WidgetCalendarMark]?
    let agenda: [String: WidgetCalendarDay]?
    let vaultKey: String?
    let actionsAck: Double?

    func covers(_ iso: String) -> Bool { iso >= from && iso <= to }
}

enum WidgetSnapshotStore {
    static let appGroupId = "group.com.kirankumarmanku.ZotlyiOS"
    /// Mirrored by WidgetBridgePlugin.snapshotPath in the app.
    static let relativePath = "widgets/snapshot.json"

    static var url: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
            .appendingPathComponent(relativePath)
    }

    static func load() -> WidgetSnapshot? {
        guard let url = url, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }

    /// Gallery previews and placeholders — what a lived-in vault looks like.
    static func sample(now: Date = Date()) -> WidgetSnapshot {
        let ms = now.timeIntervalSince1970 * 1000
        let minute = 60_000.0
        let hour = 3_600_000.0
        let today = WidgetFormat.isoDate(now)
        let yesterday = WidgetFormat.isoDate(now.addingTimeInterval(-86_400))
        return WidgetSnapshot(
            version: 1,
            generatedAt: ms,
            vaultName: "My Vault",
            theme: nil,
            notes: [
                WidgetNote(path: "inbox/Reading list.md", title: "Reading list", folder: "inbox",
                           updatedAt: ms - 25 * minute, pinned: true),
                WidgetNote(path: "inbox/Product ideas.md", title: "Product ideas", folder: "inbox",
                           updatedAt: ms - 3 * hour, pinned: false),
                WidgetNote(path: "inbox/Meeting notes.md", title: "Meeting notes", folder: "inbox",
                           updatedAt: ms - 6 * hour, pinned: false),
                WidgetNote(path: "quick/Grocery run.md", title: "Grocery run", folder: "quick",
                           updatedAt: ms - 26 * hour, pinned: false),
                WidgetNote(path: "inbox/Trip planning.md", title: "Trip planning", folder: "inbox",
                           updatedAt: ms - 2 * 24 * hour, pinned: false),
                WidgetNote(path: "inbox/Weekly review.md", title: "Weekly review", folder: "inbox",
                           updatedAt: ms - 3 * 24 * hour, pinned: false),
                WidgetNote(path: "inbox/Book notes.md", title: "Book notes", folder: "inbox",
                           updatedAt: ms - 4 * 24 * hour, pinned: false),
                WidgetNote(path: "inbox/Recipes.md", title: "Recipes", folder: "inbox",
                           updatedAt: ms - 5 * 24 * hour, pinned: false),
                WidgetNote(path: "inbox/Journal.md", title: "Journal", folder: "inbox",
                           updatedAt: ms - 6 * 24 * hour, pinned: false)
            ],
            tasks: [
                WidgetTask(id: "inbox/Today.md#0", path: "inbox/Today.md", noteTitle: "Today",
                           content: "Reply to the design review", due: today, overdue: false,
                           inProgress: false, priority: nil),
                WidgetTask(id: "inbox/Trip planning.md#2", path: "inbox/Trip planning.md",
                           noteTitle: "Trip planning", content: "Book the October flights",
                           due: yesterday, overdue: true, inProgress: false, priority: "high"),
                WidgetTask(id: "inbox/Product ideas.md#1", path: "inbox/Product ideas.md",
                           noteTitle: "Product ideas", content: "Draft the release notes",
                           due: today, overdue: false, inProgress: true, priority: nil),
                WidgetTask(id: "inbox/Today.md#3", path: "inbox/Today.md", noteTitle: "Today",
                           content: "Call the dentist", due: nil, overdue: false,
                           inProgress: false, priority: nil),
                WidgetTask(id: "inbox/Weekly review.md#0", path: "inbox/Weekly review.md",
                           noteTitle: "Weekly review", content: "Plan next week's focus",
                           due: today, overdue: false, inProgress: false, priority: nil),
                WidgetTask(id: "quick/Grocery run.md#0", path: "quick/Grocery run.md",
                           noteTitle: "Grocery run", content: "Pick up coffee beans",
                           due: nil, overdue: false, inProgress: false, priority: nil)
            ],
            taskCounts: WidgetTaskCounts(today: 6, overdue: 1),
            tasksReady: true,
            calendar: sampleCalendar(now: now),
            pinnedNote: WidgetPinnedNote(
                path: "inbox/Reading list.md", title: "Reading list", folder: "inbox",
                updatedAt: ms - 25 * minute,
                preview: "☐ The Pragmatic Programmer\n☑ Designing Data-Intensive Applications\n☐ A Philosophy of Software Design\n\nBorrow Staff Engineer from the library."
            ),
            today: sampleToday(now: now)
        )
    }

    /// The Today widget's gallery preview: two vaults' tasks and a few events.
    static func sampleToday(now: Date) -> WidgetTodayData {
        let ms = now.timeIntervalSince1970 * 1000
        let hour = 3_600_000.0
        let today = WidgetFormat.isoDate(now)
        let earlier = WidgetFormat.isoDate(now.addingTimeInterval(-2 * 86_400))
        func task(_ id: String, _ content: String, vault: String, due: String?, age: Double) -> WidgetTodayTask {
            WidgetTodayTask(id: id, path: "inbox/\(id).md", vaultKey: "zn://vaults/\(vault)", vaultName: vault,
                            noteTitle: "Notes", content: content, due: due, inProgress: false, priority: nil,
                            createdAt: ms - age * hour, line: 0, raw: "- [ ] \(content)", toggled: "- [x] \(content)")
        }
        let startOfDay = Calendar.current.startOfDay(for: now).timeIntervalSince1970 * 1000
        return WidgetTodayData(
            tasks: [
                task("a#0", "Reply to the design review", vault: "Work", due: today, age: 30),
                task("b#0", "Call the dentist", vault: "Personal", due: today, age: 2),
                task("c#0", "Draft the release notes", vault: "Work", due: nil, age: 1),
                task("d#0", "Book the October flights", vault: "Personal", due: earlier, age: 5),
                task("e#0", "Plan next week's focus", vault: "Work", due: nil, age: 48),
                task("f#0", "Pick up coffee beans", vault: "Personal", due: nil, age: 72)
            ],
            taskCount: 6,
            events: [
                WidgetTodayEvent(key: "s1", title: "Team standup", start: max(ms + hour, startOfDay + 10 * hour),
                                 end: max(ms + 1.5 * hour, startOfDay + 10.5 * hour), allDay: false, vaultName: "Work"),
                WidgetTodayEvent(key: "s2", title: "1:1 with Anil", start: max(ms + 3 * hour, startOfDay + 14 * hour),
                                 end: max(ms + 3.5 * hour, startOfDay + 14.5 * hour), allDay: false, vaultName: "Work")
            ],
            vaults: ["Work", "Personal"],
            overdueCount: 1,
            ready: true,
            actionsAck: nil
        )
    }

    /// The Calendar widget's gallery preview: a written-in week around today.
    static func sampleCalendar(now: Date) -> WidgetCalendarData {
        let day = { (offset: Int) in WidgetFormat.isoDate(now.addingTimeInterval(Double(offset) * 86_400)) }
        func task(_ id: String, _ content: String, note: String = "Daily", daily: Bool = true) -> WidgetCalendarTask {
            WidgetCalendarTask(id: id, path: "inbox/\(note).md", noteTitle: note, content: content,
                               inProgress: false, inDailyNote: daily, line: 0, raw: "- [ ] \(content)",
                               toggled: "- [x] \(content)")
        }
        return WidgetCalendarData(
            todayIso: day(0), weekStart: 1, showWeekNumbers: true, dailyEnabled: true, weeklyEnabled: false,
            from: day(-45), to: day(45),
            days: [
                day(-3): WidgetCalendarMark(dots: 2, faint: false, openTasks: 1),
                day(-1): WidgetCalendarMark(dots: 1, faint: false, openTasks: 0),
                day(0): WidgetCalendarMark(dots: 3, faint: false, openTasks: 2),
                day(1): WidgetCalendarMark(dots: 1, faint: false, openTasks: 1)
            ],
            weeks: [:],
            agenda: [
                day(0): WidgetCalendarDay(total: 3, tasks: [
                    task("s#0", "Pick up the dry cleaning", note: "Errands", daily: false),
                    task("s#1", "Book the October flights"),
                    task("s#2", "Reply to the design review")
                ]),
                day(1): WidgetCalendarDay(total: 1, tasks: [task("s#3", "Dentist at 3")]),
                day(2): WidgetCalendarDay(total: 1, tasks: [task("s#4", "Return library books", note: "Errands", daily: false)])
            ],
            vaultKey: nil, actionsAck: nil
        )
    }
}
