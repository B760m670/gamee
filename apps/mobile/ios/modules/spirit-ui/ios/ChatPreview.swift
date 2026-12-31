import UIKit
import AVFoundation
import ImageIO

/// A display-only, local thumbnail. Never hand remote URLs or arbitrary
/// files to AVFoundation. The viewer/export flow re-checks the original.
final class ChatPreview: UIImageView {
  private static let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 2
    queue.qualityOfService = .userInitiated
    return queue
  }()
  private static let cache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.totalCostLimit = 24 * 1024 * 1024
    cache.countLimit = 40
    return cache
  }()
  private var job: Operation?
  private var current = ""

  func display(_ path: String, video: Bool) {
    guard path != current else { return }
    job?.cancel()
    job = nil
    current = path
    image = nil
    guard !path.isEmpty else { return }
    if let hit = Self.cache.object(forKey: path as NSString) { image = hit; return }
    let task = BlockOperation()
    task.addExecutionBlock { [weak self, weak task] in
      guard task?.isCancelled == false, let cg = Self.thumbnail(path, video: video) else { return }
      DispatchQueue.main.async { [weak self, weak task] in
        guard let self, self.current == path, task?.isCancelled == false else { return }
        let result = UIImage(cgImage: cg)
        Self.cache.setObject(result, forKey: path as NSString, cost: cg.bytesPerRow * cg.height)
        self.image = result
        self.job = nil
      }
    }
    job = task
    Self.queue.addOperation(task)
  }

  nonisolated static func thumbnail(_ path: String, video: Bool) -> CGImage? {
    guard let url = URL(string: path), url.isFileURL, (url.host ?? "").isEmpty,
          UUID(uuidString: url.deletingPathExtension().lastPathComponent) != nil,
          let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return nil }
    let slot = url.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent
    guard ["0", "1", "2"].contains(slot) else { return nil }
    let expected = base.resolvingSymlinksInPath().appendingPathComponent("Chats/\(slot)/Media/\(url.lastPathComponent)")
    guard url.resolvingSymlinksInPath().path == expected.path,
          expected.resolvingSymlinksInPath().path == expected.path else { return nil }
    if video {
      guard ["mov", "mp4", "m4v"].contains(expected.pathExtension.lowercased()) else { return nil }
      let asset = AVURLAsset(url: expected, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
      let generator = AVAssetImageGenerator(asset: asset)
      generator.maximumSize = CGSize(width: 640, height: 640)
      generator.appliesPreferredTrackTransform = true
      return try? generator.copyCGImage(at: .zero, actualTime: nil)
    }
    guard let source = CGImageSourceCreateWithURL(expected as CFURL, nil),
          let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int,
          let height = info[kCGImagePropertyPixelHeight] as? Int,
          (1...16384).contains(width), (1...16384).contains(height),
          width * height <= 80_000_000 else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 640,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}
