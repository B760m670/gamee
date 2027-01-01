import UIKit

/// The draft stays in UITextView. Only changes in measured height, complete
/// messages and explicit control actions cross into the application.
final class ChatComposer: UIView, UITextViewDelegate {
  let input = UITextView()
  let primary = UIButton(type: .custom)
  let attach = UIButton(type: .system)
  private let placeholder = UILabel()
  private let recording = UILabel()
  private let field = UIView()
  private var lastHeight: CGFloat = 0
  private var lastWidth: CGFloat = 0
  private var sending = false
  private var primarySymbol = ""
  private var holding = false
  private var cancelled = false
  private var started: TimeInterval?
  private var timer: Timer?
  var action: ((String, String) -> Void)?
  var resize: ((CGFloat) -> Void)?
  var canRecord = true
  var isRecording = false {
    didSet {
      guard isRecording != oldValue else { return }
      timer?.invalidate()
      timer = nil
      started = isRecording ? ProcessInfo.processInfo.systemUptime : nil
      if isRecording {
        let clock = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.updateClock() }
        RunLoop.main.add(clock, forMode: .common)
        timer = clock
      }
      updateControls()
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemBackground
    field.layer.cornerCurve = .continuous
    field.layer.cornerRadius = 21
    field.clipsToBounds = true
    field.backgroundColor = .secondarySystemBackground
    input.font = .preferredFont(forTextStyle: .body)
    input.adjustsFontForContentSizeCategory = true
    input.textColor = .label
    input.backgroundColor = .clear
    input.textContainer.lineFragmentPadding = 0
    input.textContainerInset = UIEdgeInsets(top: 10, left: 13, bottom: 10, right: 13)
    input.isScrollEnabled = false
    input.delegate = self
    input.accessibilityLabel = "Сообщение"
    input.keyboardAppearance = .default
    placeholder.text = "Сообщение"
    placeholder.font = input.font
    placeholder.adjustsFontForContentSizeCategory = true
    placeholder.textColor = .secondaryLabel
    placeholder.isAccessibilityElement = false
    recording.font = .monospacedDigitSystemFont(ofSize: 14, weight: .medium)
    recording.textAlignment = .center
    recording.textColor = .systemRed
    recording.adjustsFontSizeToFitWidth = true
    recording.minimumScaleFactor = 0.65
    attach.setImage(UIImage(systemName: "plus.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 27)), for: .normal)
    attach.tintColor = .secondaryLabel
    attach.accessibilityLabel = "Прикрепить фото или видео"
    attach.addTarget(self, action: #selector(chooseChatMedia), for: .touchUpInside)
    primary.layer.cornerRadius = 22
    primary.tintColor = .white
    primary.addTarget(self, action: #selector(beginHold), for: .touchDown)
    primary.addTarget(self, action: #selector(dragVoiceButton(_:event:)), for: [.touchDragInside, .touchDragOutside])
    primary.addTarget(self, action: #selector(releaseInside), for: .touchUpInside)
    primary.addTarget(self, action: #selector(cancelHold), for: [.touchCancel, .touchUpOutside])
    for view in [attach, field, primary] { addSubview(view) }
    for view in [input, placeholder, recording] { field.addSubview(view) }
    NotificationCenter.default.addObserver(self, selector: #selector(cancelHold),
      name: UIApplication.didEnterBackgroundNotification, object: nil)
    updateControls()
  }

  required init?(coder: NSCoder) { nil }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { cancelHold(); isRecording = false }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = max(1, bounds.width - 112)
    let height = max(44, bounds.height - 6)
    field.frame = CGRect(x: 56, y: 4, width: width, height: height)
    input.frame = field.bounds
    placeholder.frame = field.bounds.insetBy(dx: 13, dy: 0)
    recording.frame = field.bounds.insetBy(dx: 6, dy: 0)
    attach.frame = CGRect(x: 6, y: height - 40, width: 44, height: 44)
    primary.frame = CGRect(x: bounds.width - 50, y: height - 40, width: 44, height: 44)
    if lastWidth != width {
      lastWidth = width
      measure()
    }
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
      lastWidth = 0
      setNeedsLayout()
    }
  }

  private func measure() {
    guard lastWidth > 1 else { return }
    let natural = ceil(input.sizeThatFits(CGSize(width: lastWidth, height: .greatestFiniteMagnitude)).height)
    let limit = max(132, ceil(input.font?.lineHeight ?? 21) * 2 + 20)
    if input.isScrollEnabled != (natural > limit) { input.isScrollEnabled = natural > limit }
    let height = min(limit, max(44, natural)) + 6
    guard height != lastHeight else { return }
    lastHeight = height
    resize?(height)
  }

  func textViewDidChange(_ textView: UITextView) {
    updateControls()
    measure()
  }

  private func updateClock() {
    let elapsed = max(0, Int(ProcessInfo.processInfo.systemUptime - (started ?? ProcessInfo.processInfo.systemUptime)))
    recording.text = cancelled ? "Запись отменена" : String(format: "● %d:%02d    ‹ Сдвиньте для отмены", elapsed / 60, elapsed % 60)
  }

  func updateControls() {
    let wasSending = sending
    sending = !input.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    placeholder.isHidden = !input.text.isEmpty || isRecording
    input.isHidden = isRecording
    recording.isHidden = !isRecording
    if isRecording { updateClock() }
    attach.isEnabled = !holding && !isRecording
    primary.isEnabled = sending || canRecord
    primary.accessibilityLabel = sending ? "Отправить сообщение" : "Голосовое сообщение"
    primary.accessibilityHint = sending ? nil : "Удерживайте для записи, отпустите для отправки. Сдвиньте влево для отмены."
    let symbol = sending ? "arrow.up" : (isRecording ? "mic.fill" : "mic")
    guard symbol != primarySymbol else { return }
    primarySymbol = symbol
    let config = UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold)
    primary.setImage(UIImage(systemName: symbol, withConfiguration: config), for: .normal)
    primary.tintColor = sending || isRecording ? .white : .label
    primary.backgroundColor = sending ? .systemBlue : (isRecording ? .systemRed : .systemGray4)
    if wasSending != sending && !UIAccessibility.isReduceMotionEnabled {
      primary.imageView?.transform = CGAffineTransform(scaleX: 0.75, y: 0.75)
      UIView.animate(withDuration: 0.16) { self.primary.imageView?.transform = .identity }
    }
  }

  @objc private func chooseChatMedia() { if attach.isEnabled { action?("attach", "") } }

  @objc private func beginHold() {
    guard canRecord, !sending, !holding, !isRecording else { return }
    cancelled = false
    holding = true
    attach.isEnabled = false
    action?("start", "")
  }

  @objc private func dragVoiceButton(_ sender: UIButton, event: UIEvent) {
    if holding, let touch = event.allTouches?.first, touch.location(in: sender).x < -38 {
      cancelled = true
      cancelHold()
    }
  }

  @objc private func cancelHold() {
    guard holding else { return }
    holding = false
    cancelled = true
    action?("cancel", "")
    updateControls()
  }

  @objc private func releaseInside() {
    if holding {
      holding = false
      action?("stop", "")
      updateControls()
    } else if sending && input.markedTextRange == nil {
      let text = input.text ?? ""
      input.text = ""
      textViewDidChange(input)
      action?("send", text)
    }
  }
}
