import SwiftUI
import WidgetKit

/// The Today widget, after the older Zotly app's: open tasks from every
/// vault on the phone (src/bridge/widget-today.ts builds the list), by
/// Home's rule: due today and overdue, or with none, what is coming up;
/// never a task with no day,
/// and below them the day's calendar events. A circle ticks a task (iOS 17;
/// the tap is logged and the app writes it, WidgetActionLog), a row opens
/// the task's line in its note, switching vault when it is in another, and
/// the + adds a task for today. Kept under its first kind so a widget
/// already on the Home Screen picks the new layout up.
struct TasksEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
    let palette: WidgetPalette
    /// `vaultKey\nid` -> the state a tap the app has yet to apply asked for.
    let marks: [String: Bool]
}

struct TasksProvider: TimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        TasksEntry(date: Date(), snapshot: WidgetSnapshotStore.sample(), palette: .fallback, marks: [:])
    }

    func getSnapshot(in context: Context, completion: @escaping (TasksEntry) -> Void) {
        let real = WidgetSnapshotStore.load()
        let empty = (real?.today?.tasks.isEmpty ?? true) && (real?.today?.events?.isEmpty ?? true)
        let snapshot = context.isPreview && empty ? WidgetSnapshotStore.sample() : real
        completion(TasksEntry(date: Date(), snapshot: snapshot, palette: WidgetPalette(theme: real?.theme),
                              marks: WidgetActionLog.marksByVault()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
        let now = Date()
        let snapshot = WidgetSnapshotStore.load()
        let palette = WidgetPalette(theme: snapshot?.theme)
        let marks = WidgetActionLog.marksByVault()
        let midnight = Calendar.current.nextDate(
            after: now, matching: DateComponents(hour: 0, minute: 0, second: 5), matchingPolicy: .nextTime
        ) ?? now.addingTimeInterval(6 * 3600)
        // An entry as each of today's events ends, so it leaves the list on
        // time, and one at midnight, when tomorrow's due tasks move up and
        // overdue labels change, without the app having to run.
        var dates: [Date] = [now]
        for event in snapshot?.today?.events ?? [] where !event.allDay {
            let end = event.endDate
            if end > now && end < midnight { dates.append(end.addingTimeInterval(1)) }
        }
        dates.append(midnight)
        let entries = Array(Set(dates)).sorted().prefix(24).map {
            TasksEntry(date: $0, snapshot: snapshot, palette: palette, marks: marks)
        }
        completion(Timeline(entries: Array(entries), policy: .atEnd))
    }
}

struct TasksWidget: Widget {
    static let kind = "md.zennotes.widgets.tasks"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: TasksProvider()) { entry in
            TasksWidgetView(entry: entry)
        }
        .configurationDisplayName("Today")
        .description("Tasks due today from all your vaults, or what is coming up, then today's events.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

/// The app's order (widget-today.ts orderTodayTasks), applied again at
/// render time because an entry past midnight has a different "today".
enum TodayOrder {
    /// Due today (and overdue), then due later soonest first, then undated;
    /// newest created first within a group.
    static func ordered(_ tasks: [WidgetTodayTask], today: String) -> [WidgetTodayTask] {
        func group(_ t: WidgetTodayTask) -> Int {
            guard let due = t.due else { return 2 }
            return due <= today ? 0 : 1
        }
        return tasks.enumerated().sorted { a, b in
            let ga = group(a.element), gb = group(b.element)
            if ga != gb { return ga < gb }
            if ga == 1, let da = a.element.due, let db = b.element.due, da != db { return da < db }
            if a.element.createdAt != b.element.createdAt { return a.element.createdAt > b.element.createdAt }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// Home's rule (the app's HomeView, widget-today.ts homeRuleTasks): what
    /// is due today or overdue, and with nothing due, what is coming up on a
    /// later day. A task with no day never shows, even from an older snapshot.
    static func shown(_ tasks: [WidgetTodayTask], today: String) -> [WidgetTodayTask] {
        let dated = ordered(tasks.filter { $0.due != nil }, today: today)
        let dueNow = dated.filter { ($0.due ?? "") <= today }
        return dueNow.isEmpty ? dated : dueNow
    }

    /// Whole days from `today` to `iso` (negative when past).
    static func days(from today: String, to iso: String) -> Int? {
        guard let a = CalendarWidgetState.date(today), let b = CalendarWidgetState.date(iso) else { return nil }
        return CalendarWidgetState.isoCalendar.dateComponents([.day], from: a, to: b).day
    }

    /// "Today", "3d late", "Tomorrow", "Dec 4"; empty for an undated task.
    static func dueLabel(_ due: String?, today: String) -> String {
        guard let due else { return "" }
        if due == today { return "Today" }
        guard let delta = days(from: today, to: due) else { return due }
        if delta < 0 { return "\(-delta)d late" }
        if delta == 1 { return "Tomorrow" }
        return WidgetFormat.shortDate(iso: due)
    }

    /// The events still to come today: timed ones until they end, all-day
    /// ones all day; all-day first, then by start.
    static func upcoming(_ events: [WidgetTodayEvent], now: Date) -> [WidgetTodayEvent] {
        let calendar = Calendar.current
        let start = calendar.startOfDay(for: now)
        let end = calendar.date(byAdding: .day, value: 1, to: start) ?? now.addingTimeInterval(86_400)
        return events
            .filter { e in
                if e.allDay { return e.startDate < end && e.endDate > start }
                return e.startDate < end && e.endDate > now
            }
            .sorted { a, b in
                if a.allDay != b.allDay { return a.allDay }
                return a.start < b.start
            }
    }
}

struct TasksWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TasksEntry

    private var data: WidgetTodayData? { entry.snapshot?.today }
    private var todayIso: String { WidgetFormat.isoDate(entry.date) }
    private var showVaults: Bool { (data?.vaults?.count ?? 1) > 1 && family != .systemSmall }

    private var tasks: [WidgetTodayTask] { TodayOrder.shown(data?.tasks ?? [], today: todayIso) }
    /// Tasks the list stands for, past the rows that fit. The snapshot keeps
    /// every task due by tomorrow, so while anything is due the rows are the
    /// whole count; otherwise it is every dated task (all coming up).
    private var listCount: Int {
        let dueNow = tasks.contains { ($0.due ?? "") <= todayIso }
        return dueNow ? tasks.count : max(tasks.count, data?.taskCount ?? 0)
    }
    private var events: [WidgetTodayEvent] { TodayOrder.upcoming(data?.events ?? [], now: entry.date) }

    /// Rows that fit, as in the older widget: tasks first, events below.
    private var budget: (tasks: Int, events: Int) {
        let eventCount = events.count
        switch family {
        case .systemSmall:
            let t = min(tasks.count, 3)
            return (t, min(eventCount, max(0, 3 - t)))
        case .systemLarge:
            let e = min(eventCount, 5)
            return (e >= 3 ? 7 : (e > 0 ? 8 : 10), e)
        default:
            let e = min(eventCount, tasks.count >= 3 ? 2 : 3)
            return (e == 0 ? 4 : 3, e)
        }
    }

    var body: some View {
        let p = entry.palette
        let fit = budget
        let shownTasks = Array(tasks.prefix(fit.tasks))
        let shownEvents = Array(events.prefix(fit.events))
        let hidden = max(0, listCount - shownTasks.count)
        VStack(alignment: .leading, spacing: 2) {
            header(p)
            if shownTasks.isEmpty && shownEvents.isEmpty {
                emptyState(p)
            } else {
                ForEach(shownTasks, id: \.rowID) { task in
                    taskRow(task, p)
                }
                if hidden > 0 && family == .systemLarge {
                    Text("+ \(hidden) more")
                        .font(.system(size: 10))
                        .foregroundColor(p.muted)
                }
                if !shownEvents.isEmpty {
                    if !shownTasks.isEmpty {
                        Rectangle()
                            .fill(p.muted.opacity(0.25))
                            .frame(height: 0.5)
                            .padding(.vertical, 3)
                    }
                    ForEach(shownEvents, id: \.key) { event in
                        eventRow(event, p)
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .zenWidgetBackground(p.bg)
        .widgetURL(ZenLinks.home)
    }

    // MARK: Header

    private func header(_ p: WidgetPalette) -> some View {
        let overdue = tasks.filter { isOverdue($0) }.count
        let open = listCount
        return HStack(spacing: 6) {
            Text("Today")
                .font(.system(size: 15, weight: .bold))
                .foregroundColor(p.accent)
            Spacer(minLength: 4)
            if overdue > 0 {
                Text("\(overdue) overdue")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(p.red)
            } else if family != .systemLarge && open > 0 {
                Text("\(open) open")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(p.muted)
            }
            if family != .systemSmall {
                Link(destination: ZenLinks.calendar(date: todayIso, add: true)) {
                    Image(systemName: "plus.circle.fill")
                        .font(.system(size: 16))
                        .foregroundColor(p.accent)
                }
            }
        }
        .frame(height: 22)
    }

    // MARK: Tasks

    private func isOverdue(_ task: WidgetTodayTask) -> Bool {
        guard let due = task.due else { return false }
        return due < todayIso
    }

    private func taskRow(_ task: WidgetTodayTask, _ p: WidgetPalette) -> some View {
        let checked = entry.marks[task.rowID] ?? false
        let overdue = isOverdue(task)
        let label = TodayOrder.dueLabel(task.due, today: todayIso)
        return HStack(spacing: 4) {
            tickButton(task, checked: checked, overdue: overdue, p)
            Link(destination: ZenLinks.task(id: task.id, path: task.path, vault: task.vaultKey)) {
                HStack(spacing: 4) {
                    Text(task.content)
                        .font(.system(size: 12.5))
                        .foregroundColor(checked ? p.muted : p.fg)
                        .strikethrough(checked, color: p.muted)
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    if showVaults, let vault = task.vaultName, !vault.isEmpty {
                        badge(vault, p)
                    }
                    if !label.isEmpty && family != .systemSmall {
                        Text(label)
                            .font(.system(size: 9.5, weight: overdue ? .semibold : .regular))
                            .foregroundColor(overdue ? p.red : p.muted)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
                .contentShape(Rectangle())
            }
        }
    }

    private func tickIcon(_ task: WidgetTodayTask, checked: Bool, overdue: Bool, _ p: WidgetPalette) -> some View {
        let symbol = checked ? "checkmark.circle.fill" : (task.inProgress == true ? "circle.lefthalf.filled" : "circle")
        return Image(systemName: symbol)
            .font(.system(size: 14))
            .foregroundColor(checked ? p.muted : (overdue ? p.red : p.accent))
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
    }

    /// A Button, not a Toggle, as on the Calendar widget: the reload after
    /// the tap draws the circle from the log. A task the widget may not tick
    /// (a file task, a repeating one in another vault) opens instead.
    @ViewBuilder
    private func tickButton(_ task: WidgetTodayTask, checked: Bool, overdue: Bool, _ p: WidgetPalette) -> some View {
        if #available(iOS 17.0, *) {
            if let toggled = task.toggled {
                Button(intent: ToggleCalendarTaskIntent(
                    checked: !checked, taskID: task.id, path: task.path, line: task.line, raw: task.raw,
                    toggled: toggled, vaultKey: task.vaultKey
                )) {
                    tickIcon(task, checked: checked, overdue: overdue, p)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(checked ? "Untick \(task.content)" : "Complete \(task.content)")
            } else {
                openIcon(task, checked: checked, overdue: overdue, p)
            }
        } else {
            openIcon(task, checked: checked, overdue: overdue, p)
        }
    }

    private func openIcon(_ task: WidgetTodayTask, checked: Bool, overdue: Bool, _ p: WidgetPalette) -> some View {
        Link(destination: ZenLinks.task(id: task.id, path: task.path, vault: task.vaultKey)) {
            tickIcon(task, checked: checked, overdue: overdue, p)
        }
    }

    // MARK: Events

    private func eventRow(_ event: WidgetTodayEvent, _ p: WidgetPalette) -> some View {
        HStack(spacing: 6) {
            Text(event.allDay ? "All day" : event.startDate.formatted(date: .omitted, time: .shortened))
                .font(.system(size: 10, design: .monospaced))
                .foregroundColor(p.muted)
                .lineLimit(1)
                .frame(minWidth: 44, alignment: .leading)
            Text(event.title)
                .font(.system(size: 11.5))
                .foregroundColor(p.fg)
                .lineLimit(1)
            Spacer(minLength: 0)
            if showVaults, let vault = event.vaultName, !vault.isEmpty {
                badge(vault, p)
            }
        }
        .frame(height: 16)
    }

    // MARK: Pieces

    /// Which vault a row is from, shown only when the list spans two or more.
    private func badge(_ name: String, _ p: WidgetPalette) -> some View {
        Text(name)
            .font(.system(size: 8, weight: .medium))
            .foregroundColor(p.muted)
            .lineLimit(1)
            .padding(.horizontal, 4)
            .padding(.vertical, 1)
            .background(Capsule().fill(p.muted.opacity(0.15)))
            .frame(maxWidth: 64)
    }

    private func emptyState(_ p: WidgetPalette) -> some View {
        let ready = data?.ready ?? false
        return VStack(alignment: .leading, spacing: 3) {
            Spacer(minLength: 0)
            if data == nil || !ready {
                Text("Open ZenNotes once")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(p.fg)
                Text("Your tasks show up after the first scan.")
                    .font(.system(size: 12))
                    .foregroundColor(p.muted)
            } else {
                Text("All clear 🎉")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(p.fg)
                Text("No open tasks or events left today.")
                    .font(.system(size: 12))
                    .foregroundColor(p.muted)
            }
            Spacer(minLength: 0)
        }
    }
}
