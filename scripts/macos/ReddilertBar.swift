// Reddilert menu bar supervisor.
//
// A small AppKit status-bar application (no Dock icon) that owns the Node
// server as a child process. Installed and started by launchd as
// com.reddilert.menubar. See scripts/install-macos.sh.

import AppKit
import Foundation

private let launchAgentLabel = "com.reddilert.menubar"
private let defaultURL = URL(string: "http://localhost:3000")!

// MARK: - Paths

/// Filesystem locations used by the app. The repository and Node paths are
/// baked into the bundle at build time; REDDILERT_HOME can point at an alternate
/// home directory (useful for testing).
private struct Paths {
    let home: URL
    let repoRoot: URL?
    let nodeURL: URL?
    let supportDir: URL
    let logDir: URL
    let serverLog: URL
    let rotatedServerLog: URL
    let lockFile: URL
    let launchAgentPlist: URL

    init() {
        let environment = ProcessInfo.processInfo.environment

        // REDDILERT_HOME may point at another checkout (a directory containing
        // src/server.js) or at an alternate home directory for logs and support
        // files. The former only changes the repo; the latter changes $HOME.
        var repoOverride: URL?
        let homePath: String
        if let override = environment["REDDILERT_HOME"], !override.isEmpty {
            let candidate = URL(fileURLWithPath: (override as NSString).expandingTildeInPath, isDirectory: true)
            if FileManager.default.fileExists(atPath: candidate.appendingPathComponent("src/server.js").path) {
                repoOverride = candidate
                homePath = NSHomeDirectory()
            } else {
                homePath = candidate.path
            }
        } else {
            homePath = NSHomeDirectory()
        }
        home = URL(fileURLWithPath: homePath, isDirectory: true)
        supportDir = home.appendingPathComponent("Library/Application Support/Reddilert", isDirectory: true)
        logDir = home.appendingPathComponent("Library/Logs/Reddilert", isDirectory: true)
        serverLog = logDir.appendingPathComponent("server.log")
        rotatedServerLog = logDir.appendingPathComponent("server.log.1")
        lockFile = supportDir.appendingPathComponent("menubar.lock")
        launchAgentPlist = home.appendingPathComponent("Library/LaunchAgents/\(launchAgentLabel).plist")

        func resource(_ name: String) -> String? {
            guard let resources = Bundle.main.resourceURL else { return nil }
            guard let text = try? String(contentsOf: resources.appendingPathComponent(name), encoding: .utf8) else {
                return nil
            }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }

        repoRoot = repoOverride ?? resource("repo.path").map { URL(fileURLWithPath: $0, isDirectory: true) }
        nodeURL = resource("node.path").map { URL(fileURLWithPath: $0) }
    }
}

// MARK: - State

private enum ServerState: Equatable {
    case stopped
    case starting
    case running
    case failed(String)

    var isStarting: Bool {
        if case .starting = self { return true }
        return false
    }
}

// MARK: - Supervisor

/// Owns the Node server process, its log, readiness detection and restart policy.
/// All state is mutated on the main thread; only Process's termination handler
/// hops over from a background queue.
private final class ServerSupervisor {
    private let paths: Paths
    var onUpdate: (() -> Void)?

    private(set) var state: ServerState = .stopped
    private(set) var url: URL = defaultURL

    private var process: Process?
    private var logHandle: FileHandle?
    private var logStartOffset: UInt64 = 0
    private var intentionalStop = false
    private var readinessTimer: Timer?
    private var restartWork: DispatchWorkItem?
    private var healthyResetWork: DispatchWorkItem?
    private var crashTimes: [Date] = []

    private let logSizeLimit: UInt64 = 5 * 1024 * 1024
    private let readinessTimeout: TimeInterval = 30
    private let restartDelay: TimeInterval = 2
    private let crashWindow: TimeInterval = 60
    private let crashLimit = 5

    init(paths: Paths) {
        self.paths = paths
    }

    // MARK: Start / stop

    func start(manual: Bool) {
        if manual { crashTimes.removeAll() }
        guard process == nil else { return }
        cancelRestarts()
        intentionalStop = false

        guard
            let repoRoot = paths.repoRoot,
            FileManager.default.fileExists(atPath: repoRoot.appendingPathComponent("src/server.js").path)
        else {
            setState(.failed("Repository not found"))
            return
        }
        guard let nodeURL = paths.nodeURL, FileManager.default.isExecutableFile(atPath: nodeURL.path) else {
            setState(.failed("Node.js not found"))
            return
        }

        do {
            try FileManager.default.createDirectory(at: paths.logDir, withIntermediateDirectories: true)
            rotateLogIfNeeded()
            logHandle = try openLogForAppending()
            try writeStartMarker()
        } catch {
            closeLog()
            setState(.failed("Cannot write log"))
            return
        }

        url = defaultURL
        setState(.starting)

        let child = Process()
        child.executableURL = nodeURL
        child.arguments = ["--env-file-if-exists=.env", "src/server.js"]
        child.currentDirectoryURL = repoRoot
        child.standardOutput = logHandle
        child.standardError = logHandle
        child.terminationHandler = { [weak self] exited in
            DispatchQueue.main.async { self?.processExited(exited) }
        }

        do {
            try child.run()
        } catch {
            closeLog()
            setState(.failed("Could not launch server"))
            return
        }

        process = child
        beginReadinessPolling()
    }

    /// Stops the child (SIGTERM, then SIGKILL after 5s) and shows stopped.
    func stop() {
        cancelRestarts()
        stopChild()
        intentionalStop = false
        setState(.stopped)
    }

    func restart() {
        cancelRestarts()
        stopChild()
        intentionalStop = false
        crashTimes.removeAll()
        start(manual: true)
    }

    /// Used on Quit and on SIGTERM/SIGINT/SIGHUP: stop the child, keep it stopped.
    func shutdown() {
        cancelRestarts()
        stopChild()
        intentionalStop = false
    }

    private func stopChild() {
        readinessTimer?.invalidate()
        readinessTimer = nil
        guard let child = process else { return }
        intentionalStop = true
        if child.isRunning {
            child.terminate()
            let deadline = Date().addingTimeInterval(5)
            while child.isRunning && Date() < deadline {
                usleep(50_000)
            }
            if child.isRunning {
                kill(child.processIdentifier, SIGKILL)
            }
        }
        child.waitUntilExit()
        process = nil
        closeLog()
    }

    // MARK: Exit handling

    private func processExited(_ exited: Process) {
        guard exited === process else { return }
        process = nil
        closeLog()
        readinessTimer?.invalidate()
        readinessTimer = nil

        if intentionalStop {
            intentionalStop = false
            return
        }

        let now = Date()
        crashTimes = crashTimes.filter { now.timeIntervalSince($0) < crashWindow }
        crashTimes.append(now)
        if crashTimes.count >= crashLimit {
            crashTimes.removeAll()
            setState(.failed("Server exited repeatedly"))
            return
        }

        setState(.starting)
        scheduleRestart(after: restartDelay)
    }

    private func scheduleRestart(after delay: TimeInterval) {
        restartWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.process == nil else { return }
            self.start(manual: false)
        }
        restartWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func cancelRestarts() {
        restartWork?.cancel()
        restartWork = nil
        healthyResetWork?.cancel()
        healthyResetWork = nil
    }

    private func scheduleCrashCounterReset() {
        healthyResetWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.state == .running else { return }
            self.crashTimes.removeAll()
        }
        healthyResetWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + crashWindow, execute: work)
    }

    // MARK: Readiness

    private func beginReadinessPolling() {
        readinessTimer?.invalidate()
        let started = Date()
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] timer in
            guard let self else {
                timer.invalidate()
                return
            }
            guard self.process?.isRunning != false else {
                // The termination handler owns the exit path.
                timer.invalidate()
                return
            }
            let segment = self.readNewestSegment()
            if segment.contains("Listening on ") {
                timer.invalidate()
                self.readinessTimer = nil
                if let parsed = Self.parseLocalURL(from: segment) {
                    self.url = parsed
                }
                self.setState(.running)
                self.scheduleCrashCounterReset()
            } else if Date().timeIntervalSince(started) >= self.readinessTimeout {
                timer.invalidate()
                self.readinessTimer = nil
                self.stopChild()
                self.intentionalStop = false
                self.setState(.failed("Server did not start"))
            }
        }
        readinessTimer = timer
        RunLoop.main.add(timer, forMode: .common)
        timer.fire()
    }

    private func readNewestSegment() -> String {
        guard let handle = try? FileHandle(forReadingFrom: paths.serverLog) else { return "" }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: logStartOffset)
            let data = try handle.readToEnd() ?? Data()
            return String(decoding: data, as: UTF8.self)
        } catch {
            return ""
        }
    }

    private static func parseLocalURL(from text: String) -> URL? {
        let pattern = "Local: (http://\\S+)"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let range = NSRange(location: 0, length: (text as NSString).length)
        let matches = regex.matches(in: text, range: range)
        guard let last = matches.last, last.numberOfRanges > 1 else { return nil }
        var value = (text as NSString).substring(with: last.range(at: 1))
        value = value.trimmingCharacters(in: CharacterSet(charactersIn: "\"'.,;)]}"))
        return URL(string: value)
    }

    // MARK: Log handling

    private func rotateLogIfNeeded() {
        let manager = FileManager.default
        guard
            let attributes = try? manager.attributesOfItem(atPath: paths.serverLog.path),
            let size = attributes[.size] as? NSNumber,
            size.uint64Value > logSizeLimit
        else { return }

        try? manager.removeItem(at: paths.rotatedServerLog)
        try? manager.moveItem(at: paths.serverLog, to: paths.rotatedServerLog)
    }

    private func openLogForAppending() throws -> FileHandle {
        let manager = FileManager.default
        if !manager.fileExists(atPath: paths.serverLog.path) {
            manager.createFile(atPath: paths.serverLog.path, contents: Data())
        }
        let handle = try FileHandle(forWritingTo: paths.serverLog)
        try handle.seekToEnd()
        logStartOffset = try handle.offset()
        return handle
    }

    private func writeStartMarker() throws {
        let timestamp = ISO8601DateFormatter().string(from: Date())
        let marker = "=== Reddilert server start \(timestamp) ===\n"
        guard let data = marker.data(using: .utf8) else { return }
        try logHandle?.write(contentsOf: data)
    }

    private func closeLog() {
        try? logHandle?.close()
        logHandle = nil
    }

    // MARK: Helpers

    private func setState(_ newState: ServerState) {
        state = newState
        onUpdate?()
    }
}

// MARK: - App delegate

private final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let paths = Paths()
    private var supervisor: ServerSupervisor?
    private var statusItem: NSStatusItem?
    private var menu: NSMenu?
    private var lockFD: Int32 = -1
    private var signalSources: [DispatchSourceSignal] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        installSignalHandlers()

        switch acquireLock() {
        case .acquired:
            break
        case .alreadyRunning:
            showAlreadyRunningAlert()
            return
        case .failed:
            showFatalAlert(
                message: "Reddilert could not start",
                details: "The single-instance lock in \(paths.supportDir.path) could not be created."
            )
            return
        }

        try? FileManager.default.createDirectory(at: paths.logDir, withIntermediateDirectories: true)

        let supervisor = ServerSupervisor(paths: paths)
        supervisor.onUpdate = { [weak self] in
            self?.refreshStatusItem()
        }
        self.supervisor = supervisor

        setupStatusItem()
        refreshStatusItem()
        supervisor.start(manual: false)
    }

    func applicationWillTerminate(_ notification: Notification) {
        supervisor?.shutdown()
    }

    // MARK: Single instance

    private enum LockResult {
        case acquired
        case alreadyRunning
        case failed
    }

    private func acquireLock() -> LockResult {
        do {
            try FileManager.default.createDirectory(at: paths.supportDir, withIntermediateDirectories: true)
        } catch {
            return .failed
        }

        let descriptor = open(paths.lockFile.path, O_RDWR | O_CREAT, S_IRUSR | S_IWUSR | S_IRGRP | S_IROTH)
        guard descriptor >= 0 else { return .failed }
        guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
            close(descriptor)
            return .alreadyRunning
        }

        lockFD = descriptor
        ftruncate(descriptor, 0)
        let pid = "\(getpid())\n"
        _ = pid.withCString { write(descriptor, $0, strlen($0)) }
        return .acquired
    }

    private func showAlreadyRunningAlert() {
        FileHandle.standardError.write(Data("Reddilert is already running; this copy will exit.\n".utf8))

        let alert = NSAlert()
        alert.messageText = "Reddilert is already running"
        alert.informativeText = "Look for the Reddilert icon in the menu bar. This second copy will quit."
        alert.alertStyle = .informational
        alert.addButton(withTitle: "OK")

        // Never leave an unattended second copy hanging on a modal alert.
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            exit(0)
        }
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        exit(0)
    }

    private func showFatalAlert(message: String, details: String) {
        FileHandle.standardError.write(Data("\(message): \(details)\n".utf8))
        let alert = NSAlert()
        alert.messageText = message
        alert.informativeText = details
        alert.alertStyle = .warning
        alert.addButton(withTitle: "OK")
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            exit(0)
        }
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        exit(0)
    }

    // MARK: Signals

    private func installSignalHandlers() {
        for signalNumber in [SIGTERM, SIGINT, SIGHUP] {
            signal(signalNumber, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
            source.setEventHandler { [weak self] in
                self?.supervisor?.shutdown()
                exit(0)
            }
            source.resume()
            signalSources.append(source)
        }
    }

    // MARK: Status item

    private func setupStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = self
        item.menu = menu
        item.button?.imagePosition = .imageOnly
        item.button?.imageScaling = .scaleProportionallyDown
        statusItem = item
        self.menu = menu
    }

    private func refreshStatusItem() {
        guard let button = statusItem?.button, let supervisor else { return }
        let symbol: String
        switch supervisor.state {
        case .running: symbol = "dot.radiowaves.left.and.right"
        case .starting: symbol = "circle.dotted"
        case .stopped: symbol = "pause.circle"
        case .failed: symbol = "exclamationmark.triangle"
        }
        let tooltip = tooltipText()
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: tooltip)
        image?.isTemplate = true
        button.image = image
        button.toolTip = tooltip
        button.setAccessibilityLabel(tooltip)
    }

    private func tooltipText() -> String {
        guard let supervisor else { return "Reddilert — Stopped — \(defaultURL.absoluteString)" }
        let target = supervisor.url.absoluteString
        switch supervisor.state {
        case .running: return "Reddilert — Running — \(target)"
        case .starting: return "Reddilert — Starting… — \(target)"
        case .stopped: return "Reddilert — Stopped — \(target)"
        case .failed(let reason): return "Reddilert — Failed — \(reason) — \(target)"
        }
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()

        let header = NSMenuItem(title: headerText(), action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)
        menu.addItem(.separator())

        let openItem = NSMenuItem(title: "Open Reddilert", action: #selector(openReddilert), keyEquivalent: "o")
        openItem.target = self
        openItem.isEnabled = true
        menu.addItem(openItem)

        guard let supervisor else { return }

        let active = supervisor.state == .running || supervisor.state.isStarting
        let startStop = NSMenuItem(
            title: active ? "Stop Server" : "Start Server",
            action: active ? #selector(stopServer) : #selector(startServer),
            keyEquivalent: ""
        )
        startStop.target = self
        startStop.isEnabled = true
        menu.addItem(startStop)

        let restartItem = NSMenuItem(title: "Restart Server", action: #selector(restartServer), keyEquivalent: "")
        restartItem.target = self
        restartItem.isEnabled = true
        menu.addItem(restartItem)

        menu.addItem(.separator())

        let revealItem = NSMenuItem(title: "Reveal Log in Finder", action: #selector(revealLog), keyEquivalent: "l")
        revealItem.target = self
        revealItem.isEnabled = true
        menu.addItem(revealItem)

        let loginItem = NSMenuItem(title: "Start at Login", action: #selector(toggleStartAtLogin), keyEquivalent: "")
        loginItem.target = self
        loginItem.state = launchAgentIsDisabled() ? .off : .on
        loginItem.isEnabled = FileManager.default.fileExists(atPath: paths.launchAgentPlist.path)
        menu.addItem(loginItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "Quit Reddilert", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        quitItem.isEnabled = true
        menu.addItem(quitItem)
    }

    private func headerText() -> String {
        guard let supervisor else { return "Reddilert — Stopped" }
        switch supervisor.state {
        case .running:
            return "Reddilert — Running · \(hostAndPort(supervisor.url))"
        case .starting:
            return "Reddilert — Starting…"
        case .stopped:
            return "Reddilert — Stopped"
        case .failed(let reason):
            return "Reddilert — Failed — \(reason)"
        }
    }

    private func hostAndPort(_ url: URL) -> String {
        guard let host = url.host else { return url.absoluteString }
        if let port = url.port {
            return "\(host):\(port)"
        }
        return host
    }

    // MARK: Actions

    @objc private func openReddilert() {
        NSWorkspace.shared.open(supervisor?.url ?? defaultURL)
    }

    @objc private func startServer() {
        supervisor?.start(manual: true)
    }

    @objc private func stopServer() {
        supervisor?.stop()
    }

    @objc private func restartServer() {
        supervisor?.restart()
    }

    @objc private func revealLog() {
        let manager = FileManager.default
        try? manager.createDirectory(at: paths.logDir, withIntermediateDirectories: true)
        if !manager.fileExists(atPath: paths.serverLog.path) {
            manager.createFile(atPath: paths.serverLog.path, contents: Data())
        }
        NSWorkspace.shared.activateFileViewerSelecting([paths.serverLog])
    }

    @objc private func toggleStartAtLogin(_ sender: NSMenuItem) {
        let wasDisabled = launchAgentIsDisabled()
        let action = wasDisabled ? "enable" : "disable"
        runLaunchctl([action, "gui/\(getuid())/\(launchAgentLabel)"])
        sender.state = wasDisabled ? .on : .off
    }

    @objc private func quitApp() {
        supervisor?.shutdown()
        exit(0)
    }

    // MARK: launchctl

    private func launchAgentIsDisabled() -> Bool {
        guard let output = launchctlOutput(["print-disabled", "gui/\(getuid())"]) else { return false }
        return output.contains("\"\(launchAgentLabel)\" => disabled")
    }

    private func runLaunchctl(_ arguments: [String]) {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = arguments
        task.standardOutput = Pipe()
        task.standardError = Pipe()
        try? task.run()
        task.waitUntilExit()
    }

    private func launchctlOutput(_ arguments: [String]) -> String? {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = arguments
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = Pipe()
        do {
            try task.run()
        } catch {
            return nil
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }
}

// MARK: - Entry point

private let application = NSApplication.shared
private let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.accessory)
application.run()
