import Capacitor
import EventKit
import UIKit

/// The phone's own calendars (everything in the Calendar app: iCloud,
/// Google, Exchange, subscribed calendars), read-only, so a vault can show
/// meetings from the calendars the person picks for it.
///
/// Only reads: nothing here creates, changes, answers or deletes an event.
/// iOS 17 and later ask for Full Access, the only level that can read events
/// ("Add Events Only" reads nothing, and the page says so). The answer to the
/// system's question is the person's; this plugin only asks when they tap
/// Allow in Settings, Calendars.
@objc(DeviceCalendarsPlugin)
public class DeviceCalendarsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DeviceCalendarsPlugin"
    public let jsName = "DeviceCalendars"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "access", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "calendars", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "events", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise)
    ]

    /// Most events one read hands to the page (a year of a busy calendar).
    private static let maxEvents = 3000

    private var store = EKEventStore()
    private let queue = DispatchQueue(label: "com.zennotes.device-calendars", qos: .userInitiated)

    /// Raw values, so the same code reads iOS 15/16's `.authorized` and iOS
    /// 17's `.fullAccess` (both 3) and `.writeOnly` (4).
    static func accessWord() -> String {
        switch EKEventStore.authorizationStatus(for: .event).rawValue {
        case 0: return "not-determined"
        case 1: return "restricted"
        case 2: return "denied"
        case 3: return "granted"
        case 4: return "write-only"
        default: return "denied"
        }
    }

    @objc func access(_ call: CAPPluginCall) {
        call.resolve(["access": Self.accessWord()])
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        let done: (Bool, Error?) -> Void = { [weak self] _, _ in
            // A store made before the answer may not see the calendars.
            self?.queue.async {
                self?.store = EKEventStore()
                call.resolve(["access": Self.accessWord()])
            }
        }
        if Self.accessWord() != "not-determined" {
            call.resolve(["access": Self.accessWord()])
            return
        }
        if #available(iOS 17.0, *) {
            store.requestFullAccessToEvents(completion: done)
        } else {
            store.requestAccess(to: .event, completion: done)
        }
    }

    @objc func calendars(_ call: CAPPluginCall) {
        guard Self.accessWord() == "granted" else {
            call.resolve(["calendars": [JSValue]()])
            return
        }
        queue.async {
            let list: [JSValue] = self.store.calendars(for: .event).map { calendar in
                var entry: JSObject = [
                    "id": calendar.calendarIdentifier,
                    "name": calendar.title
                ]
                if let account = calendar.source?.title, !account.isEmpty { entry["account"] = account }
                if let color = Self.hex(calendar.cgColor) { entry["color"] = color }
                return entry
            }
            call.resolve(["calendars": list])
        }
    }

    @objc func events(_ call: CAPPluginCall) {
        guard Self.accessWord() == "granted" else {
            call.reject("Calendar access is off for this app.")
            return
        }
        guard
            let from = Self.date(call.getString("fromIso")),
            let to = Self.date(call.getString("toIso")),
            to > from
        else {
            call.reject("That date range is not valid.")
            return
        }
        let wanted = Set(call.getArray("calendarIds", String.self) ?? [])
        queue.async {
            let calendars = self.store.calendars(for: .event).filter { wanted.contains($0.calendarIdentifier) }
            if calendars.isEmpty {
                call.resolve(["events": [JSValue]()])
                return
            }
            let predicate = self.store.predicateForEvents(withStart: from, end: to, calendars: calendars)
            let found = self.store.events(matching: predicate)
                .sorted { $0.startDate < $1.startDate }
                .prefix(Self.maxEvents)
            call.resolve(["events": found.map { Self.event($0) as JSValue }])
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.resolve()
                return
            }
            UIApplication.shared.open(url) { _ in call.resolve() }
        }
    }

    // MARK: - Shapes the page reads (bridge-contract DeviceCalendarEvent)

    private static func event(_ event: EKEvent) -> JSObject {
        let allDay = event.isAllDay
        let external: String = event.calendarItemExternalIdentifier ?? ""
        let uid: String = external.isEmpty ? event.calendarItemIdentifier : external
        let recurring: Bool = event.hasRecurrenceRules
        let original: Date = event.occurrenceDate ?? event.startDate ?? Date()
        let start: Date = event.startDate ?? original
        // EventKit ends an all-day event at 23:59:59 of its last day; the
        // page, like an .ics file, reads the end as the next day.
        let end: Date = event.endDate ?? start
        let rawTitle: String = event.title ?? ""
        let title: String = rawTitle.isEmpty ? "Untitled event" : rawTitle
        let key: String = recurring ? "\(uid)@\(instant(original, allDay: allDay))" : uid
        let endText: String = allDay ? day(end.addingTimeInterval(1)) : instant(end, allDay: false)
        let attendees: [JSValue] = (event.attendees ?? []).map { participant -> JSValue in person(participant) }
        var entry: JSObject = [:]
        entry["calendarId"] = event.calendar?.calendarIdentifier ?? ""
        entry["uid"] = uid
        entry["key"] = key
        entry["title"] = title
        entry["start"] = instant(start, allDay: allDay)
        entry["end"] = endText
        entry["allDay"] = allDay
        entry["recurring"] = recurring
        entry["attendees"] = attendees
        if let location = event.location, !location.isEmpty { entry["location"] = location }
        if let notes = event.notes, !notes.isEmpty { entry["description"] = String(notes.prefix(20_000)) }
        if let url = event.url?.absoluteString { entry["url"] = url }
        if let organizer = event.organizer { entry["organizer"] = person(organizer) }
        return entry
    }

    private static func person(_ participant: EKParticipant) -> JSObject {
        var entry: JSObject = [:]
        if let name = participant.name, !name.isEmpty { entry["name"] = name }
        let address = participant.url.absoluteString
        if address.lowercased().hasPrefix("mailto:") {
            let email = String(address.dropFirst("mailto:".count)).removingPercentEncoding ?? ""
            if !email.isEmpty { entry["email"] = email }
        }
        return entry
    }

    private static let isoOut: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter
    }()

    private static func instant(_ date: Date, allDay: Bool) -> String {
        allDay ? day(date) : isoOut.string(from: date)
    }

    /// `YYYY-MM-DD` in the phone's zone: an all-day event's own day.
    private static func day(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    private static func date(_ text: String?) -> Date? {
        guard let text = text else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: text) { return date }
        return ISO8601DateFormatter().date(from: text)
    }

    private static func hex(_ color: CGColor?) -> String? {
        guard let color = color else { return nil }
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        guard UIColor(cgColor: color).getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return nil }
        func byte(_ value: CGFloat) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }
}
