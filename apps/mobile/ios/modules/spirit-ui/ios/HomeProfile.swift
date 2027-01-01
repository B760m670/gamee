import UIKit

struct HomeProfile: Equatable {
  var name = ""
  var fingerprint = ""
  var username = ""
  var avatar = ""
  var accounts = 0
  var uploading = false
  var error = ""
  var light = false
}

final class ProfileHeader: UIView {
  let avatar = HomeAvatar()
  private let photo = UIButton(type: .custom)
  private let name = UILabel()
  private let identifier = UIButton(type: .system)
  private let qr = UIButton(type: .system)
  private let edit = UIButton(type: .system)
  var action: ((String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    qr.setImage(UIImage(systemName: "qrcode"), for: .normal)
    qr.accessibilityLabel = "Мой QR-код и сканер"
    edit.setTitle("Изм.", for: .normal)
    edit.accessibilityLabel = "Изменить профиль"
    edit.titleLabel?.font = .systemFont(ofSize: 17, weight: .medium)
    for (button, route) in [(qr, "qr"), (edit, "edit"), (photo, "photo")] {
      button.tintColor = .label
      button.accessibilityIdentifier = route
      button.addAction(UIAction { [weak self] _ in self?.action?(route) }, for: .touchUpInside)
      addSubview(button)
    }
    for button in [qr, edit] {
      button.layer.cornerRadius = 22
      button.backgroundColor = .secondarySystemGroupedBackground
      button.layer.borderWidth = 0.5
      button.layer.borderColor = UIColor.separator.cgColor
    }
    avatar.isUserInteractionEnabled = false
    photo.addSubview(avatar)
    name.textAlignment = .center
    name.font = .preferredFont(forTextStyle: .title1)
    name.adjustsFontForContentSizeCategory = true
    name.adjustsFontSizeToFitWidth = true
    name.minimumScaleFactor = 0.65
    name.numberOfLines = 2
    identifier.setTitleColor(.secondaryLabel, for: .normal)
    identifier.titleLabel?.font = .monospacedDigitSystemFont(ofSize: 16, weight: .regular)
    identifier.accessibilityHint = "Скопировать идентификатор"
    identifier.addAction(UIAction { [weak self] _ in
      guard let text = self?.identifier.currentTitle, !text.isEmpty else { return }
      UIPasteboard.general.string = text
      UINotificationFeedbackGenerator().notificationOccurred(.success)
      UIAccessibility.post(notification: .announcement, argument: "Идентификатор скопирован")
    }, for: .touchUpInside)
    addSubview(name)
    addSubview(identifier)
  }

  required init?(coder: NSCoder) { nil }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    for button in [qr, edit] { button.layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor }
  }

  func render(_ p: HomeProfile) {
    name.text = p.name.isEmpty ? "Без имени" : p.name
    identifier.setTitle(p.fingerprint, for: .normal)
    photo.isEnabled = !p.uploading
    photo.accessibilityLabel = p.avatar.isEmpty ? "Выбрать фотографию" : "Изменить фото"
    avatar.show(p.avatar, name: p.name.isEmpty ? p.username : p.name)
    setNeedsLayout()
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    let title = name.sizeThatFits(CGSize(width: max(1, size.width - 36), height: 150))
    return CGSize(width: size.width, height: 182 + ceil(title.height))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    qr.frame = CGRect(x: 16, y: 6, width: 44, height: 44)
    edit.frame = CGRect(x: width - 80, y: 6, width: 64, height: 44)
    photo.frame = CGRect(x: (width - 100) / 2, y: 16, width: 100, height: 100)
    avatar.bounds = photo.bounds
    avatar.center = CGPoint(x: 50, y: 50)
    name.frame = CGRect(x: 18, y: 128, width: max(0, width - 36), height: max(0, bounds.height - 182))
    identifier.frame = CGRect(x: 20, y: name.frame.maxY, width: max(0, width - 40), height: 44)
  }

  func scroll(_ offset: CGFloat) {
    let scale = UIAccessibility.isReduceMotionEnabled ? 1 : max(0.88, min(1.12, 1 - offset * 0.0013))
    avatar.transform = CGAffineTransform(scaleX: scale, y: scale)
  }
}
