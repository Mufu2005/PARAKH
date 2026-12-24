import AppKit
import Foundation

@main
struct RunnerApp {
    private static let delegate = RunnerDelegate()

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        app.run()
    }
}

final class RunnerDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private var status = NSTextField(labelWithString: "Starting PARAKH Runner…")
    private var process: Process?

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 430, height: 185),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "PARAKH Runner"
        window.center()
        let view = NSView(frame: window.contentView!.bounds)
        status.frame = NSRect(x: 20, y: 115, width: 390, height: 42)
        status.lineBreakMode = .byWordWrapping
        status.maximumNumberOfLines = 2
        view.addSubview(status)
        let choose = NSButton(title: "Select PARAKH folder", target: self, action: #selector(selectFolder))
        choose.frame = NSRect(x: 18, y: 67, width: 190, height: 32)
        view.addSubview(choose)
        let open = NSButton(title: "Open PARAKH", target: self, action: #selector(openWebsite))
        open.frame = NSRect(x: 215, y: 67, width: 155, height: 32)
        view.addSubview(open)
        let reset = NSButton(title: "Reset local pairing", target: self, action: #selector(resetPairing))
        reset.frame = NSRect(x: 18, y: 25, width: 170, height: 30)
        view.addSubview(reset)
        window.contentView = view
        window.makeKeyAndOrderFront(nil)
        appActivate()
        let remembered = UserDefaults.standard.string(forKey: "parakhProject")
        let suggested = (NSHomeDirectory() as NSString).appendingPathComponent("FYP/PARAKH")
        if let path = remembered ?? (FileManager.default.fileExists(atPath: suggested) ? suggested : nil) {
            start(project: path)
        } else {
            status.stringValue = "Select your PARAKH project folder to start the runner."
        }
    }

    private func appActivate() { NSApp.activate(ignoringOtherApps: true) }

    @objc private func selectFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url {
            UserDefaults.standard.set(url.path, forKey: "parakhProject")
            process?.terminate()
            start(project: url.path)
        }
    }

    @objc private func openWebsite() {
        NSWorkspace.shared.open(URL(string: "http://127.0.0.1:5173/")!)
    }

    @objc private func resetPairing() {
        guard let project = UserDefaults.standard.string(forKey: "parakhProject") else { return }
        let confirmation = NSAlert()
        confirmation.messageText = "Reset this runner's local pairing?"
        confirmation.informativeText = "The old local connection will stop. You will connect the runner again from PARAKH."
        confirmation.addButton(withTitle: "Reset")
        confirmation.addButton(withTitle: "Cancel")
        guard confirmation.runModal() == .alertFirstButtonReturn else { return }
        process?.terminate()
        process = nil
        let state = (project as NSString).appendingPathComponent(".private/local-runner/state.json")
        do {
            if FileManager.default.fileExists(atPath: state) {
                try FileManager.default.moveItem(atPath: state, toPath: state + ".backup-" + String(Int(Date().timeIntervalSince1970)))
            }
            start(project: project)
        } catch {
            status.stringValue = "Cannot reset pairing. Check the runner's private state folder."
        }
    }

    private func start(project: String) {
        UserDefaults.standard.set(project, forKey: "parakhProject")
        let entry = (project as NSString).appendingPathComponent("services/local-runner/src/main.ts")
        let dependencies = (project as NSString).appendingPathComponent("node_modules/tsx")
        guard FileManager.default.fileExists(atPath: entry), FileManager.default.fileExists(atPath: dependencies) else {
            status.stringValue = "Select the PARAKH project after installing its npm dependencies."
            return
        }
        let candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        guard let node = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            status.stringValue = "Node.js 24 is required. Install it, then reopen PARAKH Runner."
            return
        }
        let version = Process()
        version.executableURL = URL(fileURLWithPath: node)
        version.arguments = ["--version"]
        let output = Pipe()
        version.standardOutput = output
        version.standardError = FileHandle.nullDevice
        do {
            try version.run()
            version.waitUntilExit()
            let value = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            guard version.terminationStatus == 0, value.hasPrefix("v24.") else {
                status.stringValue = "PARAKH requires Node.js 24. Install it, then reopen this app."
                return
            }
        } catch {
            status.stringValue = "Could not check Node.js. Reinstall Node.js 24."
            return
        }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = ["--import", "tsx", entry]
        task.currentDirectoryURL = URL(fileURLWithPath: project, isDirectory: true)
        // Do not expose the one-time setup code in the app or fill an unread pipe.
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { [weak self] stopped in
            DispatchQueue.main.async {
                if self?.process === stopped {
                    self?.status.stringValue = "Runner stopped. Reopen the app to restart it."
                }
            }
        }
        do {
            try task.run()
            process = task
            status.stringValue = "Runner starting on this Mac. Connect it from an approved assessment in PARAKH."
        } catch {
            status.stringValue = "Runner could not start. Check Node.js 24 and project dependencies."
        }
    }

    func applicationWillTerminate(_ notification: Notification) { process?.terminate() }
}
