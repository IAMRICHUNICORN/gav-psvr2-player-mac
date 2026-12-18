import AppKit
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import Metal

// Capture only one real Brave window. Keep its window ID across video playback.
// All lifecycle methods are called on the main queue; only pixels cross queues.
final class BraveCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    static let bundleID = "com.brave.Browser"
    struct Frame {
        let pixelBuffer: CVPixelBuffer
        let reference: CVMetalTexture
        let texture: MTLTexture
    }
    private var stream: SCStream?
    var hasLiveCapture: Bool { stream != nil }
    private var generation = 0
    private(set) var windowID: CGWindowID?
    private let pixelLock = NSLock()
    private var pixels: CVPixelBuffer?
    private var activeStreamIdentity: ObjectIdentifier?
    private var cache: CVMetalTextureCache?
    private let captureQueue = DispatchQueue(label: "unicorn.brave.frames")
    var onStatus: ((String) -> Void)?

    init(device: MTLDevice) {
        super.init()
        CVMetalTextureCacheCreate(nil, nil, device, nil, &cache)
    }

    private func clearPixels() {
        pixelLock.lock()
        pixels = nil
        activeStreamIdentity = nil
        pixelLock.unlock()
    }

    func stop(forgetWindow: Bool = false) {
        generation += 1
        let previous = stream
        stream = nil
        clearPixels()
        if forgetWindow { windowID = nil }
        previous?.stopCapture { _ in }
    }

    func start() {
        stop()
        let token = generation
        onStatus?("Opening Brave…")
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: Self.bundleID).first {
            app.activate(options: [.activateIgnoringOtherApps])
            findWindow(token: token, retries: 10)
        } else if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.bundleID) {
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) {
                [weak self] _, error in
                DispatchQueue.main.async {
                    guard let self, self.generation == token else { return }
                    if error != nil { self.onStatus?("Cannot open Brave"); return }
                    self.findWindow(token: token, retries: 10)
                }
            }
        } else {
            onStatus?("Brave Browser not installed")
        }
    }

    private func findWindow(token: Int, retries: Int) {
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) {
            [weak self] content, error in
            DispatchQueue.main.async {
                guard let self, self.generation == token else { return }
                if error != nil { self.onStatus?("Screen capture unavailable — check macOS permission"); return }
                let candidates = (content?.windows ?? []).filter {
                    $0.owningApplication?.bundleIdentifier == Self.bundleID &&
                    $0.windowLayer == 0 && $0.frame.width >= 300 && $0.frame.height >= 200
                }
                let order = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                      kCGNullWindowID) as? [[String: Any]] ?? [])
                    .compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }
                let front = order.compactMap { id in candidates.first { $0.windowID == id } }.first
                let selected: SCWindow?
                if let original = self.windowID {
                    // If the previous Brave window was closed, use the active
                    // Brave window instead of getting stuck with a stale ID.
                    selected = candidates.first { $0.windowID == original } ?? front ?? candidates.first
                } else {
                    selected = front ?? candidates.first
                }
                guard let selected else {
                    if retries > 0 {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                            guard self.generation == token else { return }
                            self.findWindow(token: token, retries: retries - 1)
                        }
                    } else {
                        self.onStatus?("Brave window unavailable — open or restore it, then retry")
                    }
                    return
                }
                self.begin(selected, token: token)
            }
        }
    }

    private func begin(_ window: SCWindow, token: Int) {
        let cfg = SCStreamConfiguration()
        let scale = min(2.0, 2560.0 / max(1, window.frame.width),
                        1600.0 / max(1, window.frame.height))
        cfg.width = max(2, Int(window.frame.width * scale) / 2 * 2)
        cfg.height = max(2, Int(window.frame.height * scale) / 2 * 2)
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 60)
        cfg.queueDepth = 3
        cfg.showsCursor = true
        cfg.capturesAudio = false // Brave's ordinary system audio remains independent.
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let next = SCStream(filter: filter, configuration: cfg, delegate: self)
        do {
            try next.addStreamOutput(self, type: .screen, sampleHandlerQueue: captureQueue)
        } catch {
            onStatus?("Cannot initialise Brave capture")
            return
        }
        stream = next
        windowID = window.windowID
        pixelLock.lock()
        activeStreamIdentity = ObjectIdentifier(next)
        pixelLock.unlock()
        next.startCapture { [weak self, weak next] error in
            DispatchQueue.main.async {
                guard let self, let next else { return }
                guard self.generation == token, self.stream === next else {
                    next.stopCapture { _ in }
                    return
                }
                if error != nil {
                    self.stop()
                    self.onStatus?("Screen capture failed — check permission and Brave window")
                } else {
                    self.onStatus?("Brave in VR — mouse and keyboard control the browser")
                }
            }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of outputType: SCStreamOutputType) {
        guard outputType == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int,
              status == SCFrameStatus.complete.rawValue,
              let buffer = CMSampleBufferGetImageBuffer(sample) else { return }
        pixelLock.lock()
        if activeStreamIdentity == ObjectIdentifier(stream) { pixels = buffer }
        pixelLock.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.stream === stream else { return }
            self.stop()
            self.onStatus?("Brave capture stopped — restore the same window and retry")
        }
    }

    func frame() -> Frame? {
        pixelLock.lock()
        let buffer = pixels
        pixelLock.unlock()
        guard let buffer, let cache else { return nil }
        var ref: CVMetalTexture?
        let status = CVMetalTextureCacheCreateTextureFromImage(nil, cache, buffer, nil,
            .bgra8Unorm, CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer), 0, &ref)
        guard status == kCVReturnSuccess, let ref, let texture = CVMetalTextureGetTexture(ref)
        else { return nil }
        return Frame(pixelBuffer: buffer, reference: ref, texture: texture)
    }
}
