import UIKit

struct ChatRow: Equatable {
  var id: String
  var text: String
  var time: String
  var day = ""
  var outgoing = false
  var status = ""
  var detail = ""
  var kind = "text"
  var preview = ""
  var duration = ""
  var sender = ""
  var visual: Bool { kind == "video" || kind == "photo" }
  var audio: Bool { kind == "voice" }
  var exportable: Bool { audio || kind == "file" }
  var symbol: String {
    switch status {
    case "sending": return "ellipsis"
    case "queued": return "clock"
    case "peerAccepted": return "checkmark.circle.fill"
    case "relayAccepted": return "icloud.and.arrow.up"
    default: return "checkmark"
    }
  }
}

struct BubbleLayout {
  let bubble: CGRect
  let body: CGRect
  let height: CGFloat
  let tail: Bool
  static let stamp: CGFloat = 60
  static let dayHeight: CGFloat = 38

  init(row: ChatRow, width: CGFloat, measure: UILabel, tail: Bool) {
    self.tail = tail
    let limit = max(124, floor(width * 0.79))
    let maxBody = limit - 24 - (row.exportable ? 44 : 0)
    let stamp = row.outgoing ? Self.stamp : 39
    let box: CGSize
    if row.visual {
      let w = min(262, limit)
      box = CGSize(width: w, height: round(w * (row.kind == "video" ? 0.64 : 0.88)))
      body = CGRect(origin: .zero, size: box).insetBy(dx: 2, dy: 2)
    } else if row.audio {
      box = CGSize(width: min(250, limit), height: 60)
      body = CGRect(x: 12, y: 7, width: box.width - 64, height: 28)
    } else {
      measure.text = row.text
      let size = measure.sizeThatFits(CGSize(width: maxBody, height: .greatestFiniteMagnitude))
      let w = min(maxBody, ceil(size.width) + 1)
      let h = max(ceil(measure.font.lineHeight), ceil(size.height))
      let inline = !row.exportable && w + stamp + 7 <= maxBody && h <= ceil(measure.font.lineHeight) + 1
      body = CGRect(x: 12, y: 7, width: w, height: h)
      box = CGSize(width: row.exportable ? limit : max(w + (inline ? stamp + 7 : 0), stamp) + 24,
                   height: max(row.exportable ? 54 : 36, h + 14 + (inline ? 0 : 17)))
    }
    let y: CGFloat = row.day.isEmpty ? 1.5 : Self.dayHeight
    bubble = CGRect(x: row.outgoing ? width - box.width - 10 : 10, y: y, width: box.width, height: box.height)
    height = ceil(bubble.maxY + (tail ? 5 : 1.5))
  }
}

final class ChatBubble: UITableViewCell {
  private let bubble = UIView()
  private let body = UILabel()
  private let dateBadge = UILabel()
  private let preview = ChatPreview()
  private let control = UIImageView()
  private let stamp = UIButton(type: .custom)
  private let save = UIButton(type: .system)
  private var row: ChatRow?
  private var allowDelete = false
  var action: ((String, String) -> Void)?

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = .systemBackground
    selectionStyle = .none
    contentView.addSubview(dateBadge)
    contentView.addSubview(bubble)
    bubble.layer.cornerCurve = .continuous
    bubble.clipsToBounds = true
    dateBadge.font = .systemFont(ofSize: 13, weight: .semibold)
    dateBadge.textColor = .secondaryLabel
    dateBadge.textAlignment = .center
    dateBadge.backgroundColor = .secondarySystemBackground
    dateBadge.layer.cornerRadius = 13
    dateBadge.clipsToBounds = true
    body.numberOfLines = 0
    body.lineBreakMode = .byWordWrapping
    preview.contentMode = .scaleAspectFill
    preview.clipsToBounds = true
    preview.layer.cornerRadius = 16
    control.contentMode = .center
    save.setImage(UIImage(systemName: "square.and.arrow.down"), for: .normal)
    save.accessibilityLabel = "Сохранить в Файлы"
    save.addTarget(self, action: #selector(saveChatAttachment), for: .touchUpInside)
    stamp.titleLabel?.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    stamp.semanticContentAttribute = .forceRightToLeft
    stamp.layer.cornerRadius = 10
    stamp.addTarget(self, action: #selector(showMessageStatus), for: .touchUpInside)
    for view in [body, preview, control, save, stamp] { bubble.addSubview(view) }
    bubble.addInteraction(UIContextMenuInteraction(delegate: self))
    let tap = UITapGestureRecognizer(target: self, action: #selector(openChatItem(_:)))
    tap.cancelsTouchesInView = false
    bubble.addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    row = nil
    action = nil
    preview.display("", video: false)
    bubble.layer.removeAllAnimations()
    bubble.transform = .identity
    bubble.alpha = 1
  }

  func arrive() {
    guard !UIAccessibility.isReduceMotionEnabled else { return }
    bubble.transform = CGAffineTransform(translationX: 0, y: 8)
    bubble.alpha = 0.55
    UIView.animate(withDuration: 0.16, delay: 0, options: [.allowUserInteraction, .curveEaseOut]) {
      self.bubble.transform = .identity
      self.bubble.alpha = 1
    }
  }

  func show(_ item: ChatRow, layout: BubbleLayout, font: UIFont, playing: Bool, allowDelete: Bool) {
    row = item
    self.allowDelete = allowDelete
    accessibilityIdentifier = "message-" + item.id
    dateBadge.text = item.day
    dateBadge.isHidden = item.day.isEmpty
    let w = ceil(dateBadge.intrinsicContentSize.width) + 24
    dateBadge.frame = CGRect(x: (contentView.bounds.width - w) / 2, y: 6, width: w, height: 26)
    dateBadge.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin]
    bubble.bounds.size = layout.bubble.size
    bubble.center = CGPoint(x: layout.bubble.midX, y: layout.bubble.midY)
    bubble.backgroundColor = item.outgoing ? UIColor(red: 0.13, green: 0.43, blue: 0.9, alpha: 1) : .secondarySystemBackground
    let corners: CACornerMask = [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    bubble.layer.maskedCorners = layout.tail ? corners.subtracting(item.outgoing ? .layerMaxXMaxYCorner : .layerMinXMaxYCorner) : corners
    bubble.layer.cornerRadius = 18
    body.font = item.audio ? .monospacedDigitSystemFont(ofSize: 15, weight: .medium) : font
    body.textColor = item.outgoing ? .white : .label
    control.tintColor = item.outgoing || item.visual ? .white : .systemBlue
    save.tintColor = item.outgoing || item.visual ? .white : .systemBlue
    body.text = item.audio ? item.duration : item.text
    body.frame = item.audio ? layout.body.offsetBy(dx: 35, dy: 0) : layout.body
    body.textAlignment = item.visual ? .center : .natural
    preview.frame = layout.body
    preview.isHidden = !item.visual
    preview.display(item.visual ? item.preview : "", video: item.kind == "video")
    control.isHidden = !item.audio && item.kind != "video"
    control.frame = item.audio ? CGRect(x: 8, y: 4, width: 36, height: 38) : layout.body
    let config = UIImage.SymbolConfiguration(pointSize: item.audio ? 25 : 46, weight: .medium)
    control.image = UIImage(systemName: playing ? "pause.circle.fill" : "play.circle.fill", withConfiguration: config)
    control.layer.shadowColor = UIColor.black.cgColor
    control.layer.shadowRadius = 3
    control.layer.shadowOpacity = 0.3
    save.isHidden = !item.exportable
    save.frame = CGRect(x: bubble.bounds.width - 46, y: 0, width: 44, height: 40)
    let right = bubble.bounds.width - (item.visual ? 7 : 6)
    let stampWidth: CGFloat = item.outgoing ? 60 : 42
    stamp.frame = CGRect(x: right - stampWidth, y: bubble.bounds.height - (item.visual ? 28 : 23), width: stampWidth, height: 20)
    stamp.backgroundColor = item.visual ? .black.withAlphaComponent(0.55) : .clear
    let tint: UIColor = item.outgoing || item.visual ? .white.withAlphaComponent(0.9) : .secondaryLabel
    stamp.setTitle(item.time + (item.outgoing ? " " : ""), for: .normal)
    stamp.setTitleColor(tint, for: .normal)
    stamp.tintColor = tint
    let glyph = UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
    stamp.setImage(item.outgoing ? UIImage(systemName: item.symbol, withConfiguration: glyph) : nil, for: .normal)
    stamp.isUserInteractionEnabled = item.outgoing
    stamp.accessibilityLabel = [item.time, item.detail].filter { !$0.isEmpty }.joined(separator: ", ")
    stamp.accessibilityTraits = item.outgoing ? .button : .staticText
    body.isAccessibilityElement = true
    body.accessibilityLabel = item.audio ? (playing ? "Пауза, " : "Воспроизвести, ") + item.duration : item.text
    body.accessibilityTraits = (item.visual || item.audio || item.outgoing) ? .button : .staticText
  }

  @objc private func showMessageStatus() { if let row, row.outgoing { action?("status", row.id) } }
  @objc private func saveChatAttachment() { if let row, row.exportable { action?("save", row.id) } }
  @objc private func openChatItem(_ gesture: UITapGestureRecognizer) {
    let point = gesture.location(in: bubble)
    if (!save.isHidden && save.frame.contains(point)) || (stamp.isUserInteractionEnabled && stamp.frame.contains(point)) { return }
    guard let row else { return }
    if row.visual || row.audio { action?("open", row.id) }
    else { showMessageStatus() }
  }
}

extension ChatBubble: UIContextMenuInteractionDelegate {
  func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                              configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard let item = row, allowDelete || item.kind == "text" else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self, self.row?.id == item.id else { return nil }
      var items = [UIAction]()
      if item.kind == "text" {
        items.append(UIAction(title: "Скопировать", image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
          guard self?.row?.id == item.id else { return }
          UIPasteboard.general.setItems([["public.utf8-plain-text": item.text]], options: [.localOnly: true])
        })
      }
      if self.allowDelete {
        items.append(UIAction(title: "Удалить", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in
          guard let self, self.row?.id == item.id else { return }
          self.action?("delete", item.id)
        })
      }
      return UIMenu(children: items)
    }
  }
}
