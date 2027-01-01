import UIKit

struct HomeRow: Equatable {
  var kind: String
  var id: String
  var title: String
  var subtitle = ""
  var time = ""
  var avatar = ""
  var initials = ""
  var busy = false
  var key: String { kind + ":" + id }
  var peer: String? { ["chat", "contact", "pending", "saved", "found"].contains(kind) ? id : nil }
  var removalTitle: String? {
    switch kind {
    case "chat": return "Удалить чат"
    case "contact": return "Удалить контакт"
    default: return nil
    }
  }
}

private final class FeedCell: UITableViewCell {
  private let avatar = HomeAvatar()
  private let icon = UIImageView()
  private let title = UILabel()
  private let detail = UILabel()
  private let time = UILabel()

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = .systemBackground
    selectedBackgroundView = UIView()
    selectedBackgroundView?.backgroundColor = .secondarySystemBackground
    icon.contentMode = .center
    icon.tintColor = .systemBlue
    icon.backgroundColor = .secondarySystemBackground
    icon.layer.cornerRadius = 26
    title.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17, weight: .semibold))
    detail.font = .preferredFont(forTextStyle: .subheadline)
    time.font = .preferredFont(forTextStyle: .caption1)
    detail.textColor = .secondaryLabel
    time.textColor = .secondaryLabel
    time.setContentCompressionResistancePriority(.required, for: .horizontal)
    for label in [title, detail, time] { label.adjustsFontForContentSizeCategory = true }
    let top = UIStackView(arrangedSubviews: [title, time])
    top.alignment = .firstBaseline
    top.spacing = 8
    let labels = UIStackView(arrangedSubviews: [top, detail])
    labels.axis = .vertical
    labels.spacing = 4
    for v in [avatar, icon, labels] {
      v.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(v)
    }
    NSLayoutConstraint.activate([
      avatar.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
      avatar.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
      avatar.widthAnchor.constraint(equalToConstant: 52),
      avatar.heightAnchor.constraint(equalToConstant: 52),
      icon.centerXAnchor.constraint(equalTo: avatar.centerXAnchor),
      icon.centerYAnchor.constraint(equalTo: avatar.centerYAnchor),
      icon.widthAnchor.constraint(equalTo: avatar.widthAnchor),
      icon.heightAnchor.constraint(equalTo: avatar.heightAnchor),
      labels.leadingAnchor.constraint(equalTo: avatar.trailingAnchor, constant: 12),
      labels.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      labels.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
      labels.topAnchor.constraint(greaterThanOrEqualTo: contentView.topAnchor, constant: 10),
      contentView.heightAnchor.constraint(greaterThanOrEqualToConstant: 72),
    ])
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) { nil }

  func show(_ row: HomeRow) {
    title.text = row.title
    time.text = row.time
    time.textColor = row.kind == "requests" ? .systemBlue : .secondaryLabel
    detail.text = row.subtitle
    detail.isHidden = row.subtitle.isEmpty
    icon.isHidden = row.peer != nil
    avatar.isHidden = !icon.isHidden
    icon.image = icon.isHidden ? nil : UIImage(systemName: row.kind == "requests" ? "tray.full.fill" : "person.2.fill")
    avatar.show(row.avatar, name: row.initials)
    accessibilityLabel = [row.title, row.subtitle, row.time].filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

final class HomeFeed: NSObject, UITableViewDelegate {
  let table = UITableView(frame: .zero, style: .plain)
  var action: ((String, String) -> Void)?
  var visible: (([String]) -> Void)?
  private var rows = [String: HomeRow]()
  private var peers = Set<String>()
  private var scheduled = false
  private lazy var source = UITableViewDiffableDataSource<Int, String>(tableView: table) {
    [weak self] table, path, key in
    guard let row = self?.rows[key] else { return UITableViewCell() }
    if row.kind == "pending" {
      let cell = table.dequeueReusableCell(withIdentifier: "pending", for: path) as! RequestCell
      cell.show(row)
      cell.onRequest = { [weak self] route, id in
        guard let self, let current = self.rows[key], current.id == id, !current.busy else { return }
        self.action?(route, id)
      }
      return cell
    }
    if ["section", "note", "button"].contains(row.kind) {
      let cell = table.dequeueReusableCell(withIdentifier: "directory", for: path) as! DirectoryCell
      cell.show(row)
      return cell
    }
    let cell = table.dequeueReusableCell(withIdentifier: "entry", for: path) as! FeedCell
    cell.show(row)
    return cell
  }

  override init() {
    super.init()
    table.backgroundColor = .systemBackground
    table.delegate = self
    table.separatorInset = UIEdgeInsets(top: 0, left: 80, bottom: 0, right: 0)
    table.estimatedRowHeight = 72
    table.rowHeight = UITableView.automaticDimension
    table.register(FeedCell.self, forCellReuseIdentifier: "entry")
    table.register(RequestCell.self, forCellReuseIdentifier: "pending")
    table.register(DirectoryCell.self, forCellReuseIdentifier: "directory")
    table.keyboardDismissMode = .onDrag
  }

  func update(_ items: [HomeRow]) {
    var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
    snapshot.appendSections([0])
    var next = [String: HomeRow]()
    var changed = [String]()
    var keys = [String]()
    for row in items where !row.id.isEmpty {
      guard next.updateValue(row, forKey: row.key) == nil else { continue }
      keys.append(row.key)
      if let old = rows[row.key], old != row { changed.append(row.key) }
    }
    rows = next
    snapshot.appendItems(keys)
    if !changed.isEmpty { snapshot.reconfigureItems(changed) }
    source.apply(snapshot, animatingDifferences: false)
    reportVisible()
  }

  private func row(at path: IndexPath) -> HomeRow? {
    guard let key = source.itemIdentifier(for: path) else { return nil }
    return rows[key]
  }

  func tableView(_ tableView: UITableView, shouldHighlightRowAt indexPath: IndexPath) -> Bool {
    guard let row = row(at: indexPath) else { return false }
    return !row.busy && row.kind != "note" && row.kind != "section"
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    guard self.tableView(tableView, shouldHighlightRowAt: indexPath), let row = row(at: indexPath) else { return }
    action?(row.kind, row.id)
  }

  func tableView(_ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath,
                 point: CGPoint) -> UIContextMenuConfiguration? {
    guard let row = row(at: indexPath), let title = row.removalTitle else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      UIMenu(children: [UIAction(title: title, image: UIImage(systemName: "trash"), attributes: .destructive) {
        [weak self] _ in self?.action?("remove", row.id)
      }])
    }
  }

  func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath)
    -> UISwipeActionsConfiguration? {
    guard let row = row(at: indexPath), row.removalTitle != nil else { return nil }
    let remove = UIContextualAction(style: .destructive, title: "Удалить") { [weak self] _, _, finish in
      finish(false)
      self?.action?("remove", row.id)
    }
    let actions = UISwipeActionsConfiguration(actions: [remove])
    actions.performsFirstActionWithFullSwipe = false
    return actions
  }

  func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
    reportVisible()
  }

  func tableView(_ tableView: UITableView, didEndDisplaying cell: UITableViewCell, forRowAt indexPath: IndexPath) {
    reportVisible()
  }

  // Coalesce UIKit reuse callbacks. Only visible peer IDs cross the bridge.
  func reportVisible() {
    guard !scheduled else { return }
    scheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.scheduled = false
      let paths = self.table.isHidden || self.table.window == nil ? [] : self.table.indexPathsForVisibleRows ?? []
      let next = Set(paths.compactMap { self.row(at: $0)?.peer })
      if self.peers != next {
        self.peers = next
        self.visible?(Array(next))
      }
    }
  }
}
