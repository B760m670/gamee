import ExpoModulesCore
import Photos
import UIKit

/// Local copies are private until the user explicitly exports one.
/// Never construct a destination from a sender-controlled filename.
enum ChatMediaFiles {
  static func send(_ bytes: Data, slot: Int, mime: String, enqueue: () throws -> String) throws -> [String: Any] {
    let dir = ChatManager.mediaDirectory(slot: slot)
    var file = dir.appendingPathComponent(UUID().uuidString)
      .appendingPathExtension(ChatManager.fileExtension(forMime: mime))
    try bytes.write(to: file, options: .atomic)
    do {
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try file.setResourceValues(values)
      let id = try enqueue()
      return ["localId": id, "localPath": file.absoluteString, "totalSize": bytes.count]
    } catch {
      try? FileManager.default.removeItem(at: file)
      throw error
    }
  }

  // iOS can move the app's home directory when installing an update.
  // Recover the generated basename under the current chat directory.
  static func resolve(_ path: String, includeCache: Bool = true) -> URL? {
    guard let old = URL(string: path), old.isFileURL else { return nil }
    let file: URL
    if old.deletingLastPathComponent().lastPathComponent == "Media",
       UUID(uuidString: old.deletingPathExtension().lastPathComponent) != nil {
      let parent = old.deletingLastPathComponent().deletingLastPathComponent()
      guard let slot = Int(parent.lastPathComponent), slot >= 0, slot < 3,
            parent.deletingLastPathComponent().lastPathComponent == "Chats" else { return nil }
      file = ChatManager.mediaDirectory(slot: slot).appendingPathComponent(old.lastPathComponent)
    } else {
      let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      guard includeCache, old.resolvingSymlinksInPath().path.hasPrefix(cache.resolvingSymlinksInPath().path + "/") else { return nil }
      file = old
    }
    guard FileManager.default.isReadableFile(atPath: file.path) else { return nil }
    return file
  }

  static func saveToPhotos(_ file: URL, video: Bool, promise: Promise) {
    guard Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") != nil else {
      promise.reject("E_PHOTOS", "Сохраните вложение в «Файлы».")
      return
    }
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { access in
      guard access == .authorized || access == .limited else {
        promise.reject("E_PHOTOS", "Разрешите добавлять снимки в «Фото» или выберите «Файлы».")
        return
      }
      PHPhotoLibrary.shared().performChanges({
        PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: file, options: nil)
      }, completionHandler: { ok, _ in
        if ok { promise.resolve("gallery") }
        else { promise.reject("E_SAVE", "Не удалось добавить в «Фото». Попробуйте сохранить в «Файлы».") }
      })
    }
  }
}

final class ChatFileExporter: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private var pending: Promise?

  func present(_ url: URL, from presenter: UIViewController?, promise: Promise) {
    guard let presenter, presenter.viewIfLoaded?.window != nil, pending == nil else {
      promise.reject("E_SAVE", "Не удалось открыть «Файлы».")
      return
    }
    let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
    pending = promise
    picker.delegate = self
    picker.presentationController?.delegate = self
    presenter.present(picker, animated: true)
  }

  private func finish(_ saved: Bool) {
    let promise = pending
    pending = nil
    promise?.resolve(saved ? "files" : "cancelled")
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    finish(!urls.isEmpty)
  }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(false) }
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish(false) }
}
