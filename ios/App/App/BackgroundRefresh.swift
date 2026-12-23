import BackgroundTasks
import Capacitor
import UIKit
import WidgetKit

/// The one bridge view controller this process runs. The scene's window
/// shows it, and a background refresh (BackgroundRefresh) that wakes the app
/// with no scene connected starts it without a window, so the page boots,
/// syncs and republishes the widgets off screen. When a scene connects later
/// it takes the controller that is already running instead of booting a
/// second page: two pages would run two sync engines on one vault.
enum BridgeHost {
    /// Main thread only.
    private static var shared: ZNViewController?

    static func controller() -> ZNViewController {
        if let shared { return shared }
        let made = UIStoryboard(name: "Main", bundle: nil).instantiateInitialViewController() as? ZNViewController
            ?? ZNViewController()
        shared = made
        return made
    }

    /// Starts the page without a window. The web view is created with a zero
    /// frame; give it the screen's size so the page lays out as a phone until
    /// a window takes it.
    static func startWithoutWindow() {
        let controller = controller()
        guard !controller.isViewLoaded else { return }
        controller.loadViewIfNeeded()
        controller.view.frame = UIScreen.main.bounds
    }
}

/// Background App Refresh (src/bridge/background-refresh.ts). iOS wakes the
/// app now and then, at times it picks from how the phone is used; each wake
/// syncs the open vault (S3, Google Drive or ZenNotes Cloud, whichever it
/// uses), applies the widgets' logged task taps and republishes the widget
/// snapshot, so the Home Screen widgets keep up without opening the app.
///
/// iOS gives a wake about 30 seconds. When it ends the time first the page
/// hears `expired`, stops its sync requests the way leaving the app does (a
/// run cut short is a dropped connection to the sync engine, never deletes)
/// and the next wake or the next open finishes the sync.
enum BackgroundRefresh {
    /// Listed in Info.plist BGTaskSchedulerPermittedIdentifiers.
    static let taskIdentifier = "com.kirankumarmanku.ZotlyiOS.refresh"
    /// The soonest iOS may run the next wake; it usually runs later.
    private static let interval: TimeInterval = 20 * 60

    // Main thread only.
    private static var task: BGTask?
    private static var runId: String?
    private static var pending: [String: Any]?
    private static weak var plugin: BackgroundRefreshPlugin?

    /// From application(_:didFinishLaunchingWithOptions:), before it returns.
    static func register() {
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: .main) { task in
            start(task)
        }
        if !registered { NSLog("Zotly: background refresh could not be registered") }
    }

    /// Asks iOS for the next wake. Called when the app leaves the screen and
    /// at the start of every wake. Fails quietly when Background App Refresh
    /// is off for the app or in Low Power Mode.
    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: interval)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            NSLog("Zotly: background refresh not scheduled: \(error.localizedDescription)")
        }
    }

    private static func start(_ next: BGTask) {
        // The next wake first, so a run that iOS cuts short still leaves one.
        schedule()
        finish(success: false)
        let id = UUID().uuidString
        task = next
        runId = id
        next.expirationHandler = {
            DispatchQueue.main.async { expire(id) }
        }
        let event: [String: Any] = [
            "id": id,
            "at": Date().timeIntervalSince1970 * 1000,
            "appActive": UIApplication.shared.applicationState == .active
        ]
        BridgeHost.startWithoutWindow()
        if let plugin {
            plugin.notifyListeners("refresh", data: event, retainUntilConsumed: true)
        } else {
            pending = event
        }
    }

    /// The page's plugin exists (the bridge loaded): hand it a wake that
    /// came first. Held until the page listens.
    static func attach(_ next: BackgroundRefreshPlugin) {
        plugin = next
        if let event = pending {
            pending = nil
            next.notifyListeners("refresh", data: event, retainUntilConsumed: true)
        }
    }

    /// The page finished the wake it was handed.
    static func done(id: String, success: Bool) {
        guard id == runId else { return }
        WidgetCenter.shared.reloadAllTimelines()
        finish(success: success)
    }

    private static func expire(_ id: String) {
        guard id == runId else { return }
        plugin?.notifyListeners("expired", data: ["id": id])
        WidgetCenter.shared.reloadAllTimelines()
        finish(success: false)
    }

    private static func finish(success: Bool) {
        task?.setTaskCompleted(success: success)
        task = nil
        runId = nil
        pending = nil
    }
}

@objc(BackgroundRefreshPlugin)
public class BackgroundRefreshPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BackgroundRefreshPlugin"
    public let jsName = "ZenBackgroundRefresh"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "done", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        DispatchQueue.main.async { BackgroundRefresh.attach(self) }
    }

    @objc func done(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let success = call.getBool("success") ?? false
        DispatchQueue.main.async {
            BackgroundRefresh.done(id: id, success: success)
            call.resolve()
        }
    }
}
