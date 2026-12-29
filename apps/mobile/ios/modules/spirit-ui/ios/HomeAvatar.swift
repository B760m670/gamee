import UIKit
import ImageIO

/// The core owns and validates blobs. This view only decodes bounded, local
/// thumbnails. Never turn peer-provided data into a URL request.
final class HomeAvatar: UIView {
  private static let cache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.totalCostLimit = 12 * 1024 * 1024
    cache.countLimit = 160
    return cache
  }()
  private static let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 2
    queue.qualityOfService = .userInitiated
    return queue
  }()

  private let photo = UIImageView()
  private let initials = UILabel()
  private var currentPath = ""
  private var job: Operation?

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = true
    backgroundColor = .tertiarySystemFill
    initials.textAlignment = .center
    initials.textColor = .secondaryLabel
    photo.contentMode = .scaleAspectFill
    addSubview(initials)
    addSubview(photo)
    isAccessibilityElement = false
    accessibilityElementsHidden = true
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
    photo.frame = bounds
    initials.frame = bounds
    initials.font = .systemFont(ofSize: max(14, bounds.height * 0.33), weight: .semibold)
  }

  func show(_ path: String, name: String) {
    initials.text = name.isEmpty ? "?" : String(name.prefix(2)).uppercased()
    if path == currentPath && (photo.image != nil || job != nil) { return }
    job?.cancel()
    job = nil
    currentPath = path
    photo.image = nil
    initials.isHidden = false
    guard !path.isEmpty else { return }
    if let image = Self.cache.object(forKey: path as NSString) {
      photo.image = image
      initials.isHidden = true
      return
    }
    let task = BlockOperation()
    task.addExecutionBlock { [weak self, weak task] in
      guard task?.isCancelled == false else { return }
      let image = Self.thumbnail(path)
      DispatchQueue.main.async { [weak self, weak task] in
        guard let self, self.currentPath == path, task?.isCancelled == false else { return }
        self.job = nil
        guard let image else { return }
        let result = UIImage(cgImage: image)
        Self.cache.setObject(result, forKey: path as NSString, cost: image.bytesPerRow * image.height)
        self.photo.image = result
        self.initials.isHidden = true
      }
    }
    job = task
    Self.queue.addOperation(task)
  }

  nonisolated static func thumbnail(_ path: String) -> CGImage? {
    guard let url = URL(string: path), url.isFileURL,
          url.host == nil || url.host == "" || url.host == "localhost",
          url.lastPathComponent.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
          let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return nil }
    let expected = base.appendingPathComponent("Blobs").appendingPathComponent(url.lastPathComponent)
    guard url.standardizedFileURL.path == expected.standardizedFileURL.path,
          expected.resolvingSymlinksInPath().deletingLastPathComponent().path ==
            base.resolvingSymlinksInPath().appendingPathComponent("Blobs").path,
          let source = CGImageSourceCreateWithURL(expected as CFURL, nil),
          let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int,
          let height = info[kCGImagePropertyPixelHeight] as? Int,
          (1...4096).contains(width), (1...4096).contains(height)
    else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 320,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}
