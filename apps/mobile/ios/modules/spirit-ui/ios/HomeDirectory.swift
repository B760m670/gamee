import UIKit

/// A pending conversation has independent controls. Selecting the row only
/// opens the preview. Neither a swipe nor a context menu can give consent.
final class RequestCell: UITableViewCell {
  private let avatar = HomeAvatar()
  private let name = UILabel()
  private let summary = UILabel()
  private let time = UILabel()
  let accept = UIButton(type: .system)
  let options = UIButton(type: .system)
  private var id = ""
  var onRequest: ((String, String) -> Void)?

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = .systemBackground
    selectedBackgroundView = UIView()
    selectedBackgroundView?.backgroundColor = .secondarySystemGroupedBackground
    name.font = .preferredFont(forTextStyle: .headline)
    name.accessibilityHint = "Открыть без принятия запроса"
    name.accessibilityTraits = .button
    summary.font = .preferredFont(forTextStyle: .subheadline)
    summary.textColor = .secondaryLabel
    summary.numberOfLines = 2
    time.font = .preferredFont(forTextStyle: .caption1)
    time.textColor = .secondaryLabel
    time.setContentCompressionResistancePriority(.required, for: .horizontal)
    for label in [name, time, summary] { label.adjustsFontForContentSizeCategory = true }
    let heading = UIStackView(arrangedSubviews: [name, time])
    heading.alignment = .firstBaseline
    heading.spacing = 8
    var style = UIButton.Configuration.filled()
    style.title = "Принять"
    style.cornerStyle = .capsule
    style.buttonSize = .small
    style.baseBackgroundColor = .systemBlue
    style.baseForegroundColor = .white
    style.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 18, bottom: 6, trailing: 18)
    accept.configuration = style
    accept.accessibilityIdentifier = "acceptRequest"
    accept.addAction(UIAction { [weak self] _ in self?.dispatchRequest("accept") }, for: .touchUpInside)
    options.setImage(UIImage(systemName: "ellipsis.circle", withConfiguration: UIImage.SymbolConfiguration(pointSize: 20)), for: .normal)
    options.tintColor = .secondaryLabel
    options.accessibilityIdentifier = "requestOptions"
    options.addAction(UIAction { [weak self] _ in self?.dispatchRequest("options") }, for: .touchUpInside)
    let controls = UIStackView(arrangedSubviews: [accept, UIView(), options])
    controls.alignment = .center
    let stack = UIStackView(arrangedSubviews: [heading, summary, controls])
    stack.axis = .vertical
    stack.spacing = 4
    for v in [avatar, stack] {
      v.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(v)
    }
    NSLayoutConstraint.activate([
      avatar.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 14),
      avatar.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
      avatar.heightAnchor.constraint(equalToConstant: 52),
      avatar.widthAnchor.constraint(equalToConstant: 52),
      stack.leadingAnchor.constraint(equalTo: avatar.trailingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 14),
      stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -8),
      options.widthAnchor.constraint(equalToConstant: 44),
      options.heightAnchor.constraint(equalToConstant: 44),
      accept.heightAnchor.constraint(greaterThanOrEqualToConstant: 40),
    ])
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    id = ""
    onRequest = nil
  }

  private func dispatchRequest(_ key: String) {
    guard !id.isEmpty, accept.isEnabled else { return }
    onRequest?(key, id)
  }

  func show(_ row: HomeRow) {
    id = row.id
    name.text = row.title
    summary.text = row.subtitle
    time.text = row.time
    avatar.show(row.avatar, name: row.initials)
    accept.configuration?.showsActivityIndicator = row.busy
    accept.configuration?.title = row.busy ? nil : "Принять"
    accept.accessibilityLabel = row.busy ? "Сохраняем решение" : "Принять запрос от " + row.title
    options.accessibilityLabel = "Действия с запросом от " + row.title
    accept.isEnabled = !row.busy
    options.isEnabled = !row.busy
  }
}

/// Hints, actions and headings share the same scrolling surface as matches.
/// Long descriptions remain reachable with the software keyboard visible.
final class DirectoryCell: UITableViewCell {
  private let indicator = UIActivityIndicatorView(style: .medium)

  func show(_ row: HomeRow) {
    let button = row.kind == "button"
    let section = row.kind == "section"
    backgroundColor = .systemBackground
    selectionStyle = button ? .default : .none
    separatorInset = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 16)
    var config = UIListContentConfiguration.subtitleCell()
    config.text = row.title
    config.textProperties.font = .preferredFont(forTextStyle: section ? .footnote : button ? .headline : .body)
    config.textProperties.color = section ? .secondaryLabel : button ? .systemBlue : .label
    config.textProperties.numberOfLines = 0
    config.secondaryText = row.subtitle.isEmpty ? nil : row.subtitle
    config.secondaryTextProperties.numberOfLines = 0
    config.secondaryTextProperties.color = .secondaryLabel
    config.textToSecondaryTextVerticalPadding = 5
    config.directionalLayoutMargins = NSDirectionalEdgeInsets(top: section ? 16 : 12, leading: 16,
                                                              bottom: section ? 7 : 12, trailing: 16)
    if button {
      let symbols = ["internet": "globe", "network": "wifi.exclamationmark", "accounts": "person.2",
                     "inspect": "link", "qr": "qrcode", "retry": "arrow.clockwise"]
      config.image = UIImage(systemName: symbols[row.id] ?? "chevron.right")
      config.imageProperties.tintColor = .systemBlue
    }
    contentConfiguration = config
    accessoryView = row.busy ? indicator : nil
    if row.busy { indicator.startAnimating() } else { indicator.stopAnimating() }
    isAccessibilityElement = true
    accessibilityLabel = [row.title, row.subtitle].filter { !$0.isEmpty }.joined(separator: ", ")
    accessibilityTraits = section ? .header : button ? .button : .staticText
  }
}
