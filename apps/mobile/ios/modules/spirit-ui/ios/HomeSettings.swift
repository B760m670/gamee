import UIKit

final class HomeSettings: NSObject, UITableViewDelegate, UITableViewDataSource {
  let table = UITableView(frame: .zero, style: .insetGrouped)
  let header = ProfileHeader()
  var action: ((String) -> Void)?
  private lazy var lightSwitch: UISwitch = {
    let toggle = UISwitch()
    toggle.accessibilityLabel = "Светлая тема"
    toggle.addAction(UIAction { [weak self] _ in self?.changeAppearance() }, for: .valueChanged)
    return toggle
  }()

  private func changeAppearance() {
    action?(lightSwitch.isOn ? "light" : "dark")
  }

  private var model: HomeProfile?
  private struct Entry {
    let route: String
    let name: String
    let symbol: String
    let color: UIColor
    var value = ""
  }
  private var groups = [[Entry]]()
  private var icons = [String: UIImage]()

  private func icon(for entry: Entry) -> UIImage {
    if let cached = icons[entry.route] { return cached }
    let size = CGSize(width: 30, height: 30)
    let configuration = UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
    let symbol = UIImage(systemName: entry.symbol, withConfiguration: configuration)?
      .withTintColor(.white, renderingMode: .alwaysOriginal)
    let icon = UIGraphicsImageRenderer(size: size).image { _ in
      entry.color.setFill()
      UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 8).fill()
      if let symbol {
        symbol.draw(at: CGPoint(x: (size.width - symbol.size.width) / 2,
                                y: (size.height - symbol.size.height) / 2))
      }
    }.withRenderingMode(.alwaysOriginal)
    icons[entry.route] = icon
    return icon
  }

  override init() {
    super.init()
    table.backgroundColor = .systemGroupedBackground
    table.delegate = self
    table.dataSource = self
    table.alwaysBounceVertical = true
    table.estimatedRowHeight = 48
    table.rowHeight = UITableView.automaticDimension
    table.sectionHeaderHeight = 10
    table.sectionFooterHeight = UITableView.automaticDimension
    table.tableHeaderView = header
    header.action = { [weak self] route in self?.action?(route) }
  }

  func render(_ p: HomeProfile) {
    guard model != p else { return }
    model = p
    header.render(p)
    lightSwitch.isOn = p.light
    let photo = p.avatar.isEmpty ? "Выбрать фотографию" : "Изменить фото"
    groups = [
      [
        Entry(route: "photo", name: p.uploading ? "Сохранение…" : photo, symbol: "camera.fill", color: .systemBlue),
        Entry(route: "username", name: "Имя пользователя", symbol: "at", color: .systemCyan,
              value: p.username.isEmpty ? "Задать" : "@" + p.username),
        Entry(route: "accounts", name: "Аккаунты", symbol: "person.2.fill", color: .systemGreen,
              value: p.accounts > 1 ? String(p.accounts) : ""),
      ],
      [
        Entry(route: "privacy", name: "Конфиденциальность", symbol: "lock.fill", color: .systemPurple),
        Entry(route: "appearance", name: "Светлая тема", symbol: "sun.max.fill", color: .systemOrange),
        Entry(route: "network", name: "Сеть", symbol: "globe", color: .systemBlue),
      ]
    ]
    resizeHeader()
    table.reloadData()
  }

  func resizeHeader() {
    guard table.bounds.width > 0 else { return }
    let size = header.sizeThatFits(table.bounds.size)
    if size != header.bounds.size {
      header.frame.size = size
      table.tableHeaderView = header
    }
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    header.scroll(scrollView.contentOffset.y + scrollView.adjustedContentInset.top)
  }

  func numberOfSections(in tableView: UITableView) -> Int { groups.count }
  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { groups[section].count }
  func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
    if section == 1, let version = Bundle.main.object(forInfoDictionaryKey: "SpiritChannelVersion") as? String {
      return "SpiritChat · " + version
    }
    guard section == 0, let p = model, !p.error.isEmpty else { return nil }
    return p.error
  }

  func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let row = groups[path.section][path.row]
    let cell = tableView.dequeueReusableCell(withIdentifier: "setting") ??
      UITableViewCell(style: .default, reuseIdentifier: "setting")
    var content = UIListContentConfiguration.valueCell()
    content.text = row.name
    content.textProperties.numberOfLines = 0
    content.textProperties.color = row.route == "photo" ? .systemBlue : .label
    content.secondaryText = row.value.isEmpty ? nil : row.value
    content.secondaryTextProperties.numberOfLines = 1
    content.secondaryTextProperties.lineBreakMode = .byTruncatingTail
    content.image = icon(for: row)
    content.imageProperties.reservedLayoutSize = CGSize(width: 30, height: 30)
    content.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 9, leading: 14, bottom: 9, trailing: 12)
    content.imageToTextPadding = 12
    cell.contentConfiguration = content
    cell.accessoryView = row.route == "appearance" ? lightSwitch : nil
    cell.accessoryType = ["photo", "appearance"].contains(row.route) ? .none : .disclosureIndicator
    cell.accessibilityIdentifier = row.route
    cell.accessibilityTraits = .button
    cell.isUserInteractionEnabled = row.route != "photo" || model?.uploading != true
    cell.separatorInset = UIEdgeInsets(top: 0, left: 56, bottom: 0, right: 0)
    return cell
  }

  func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
    tableView.deselectRow(at: path, animated: true)
    let key = groups[path.section][path.row].route
    if key == "photo" && model?.uploading == true { return }
    if key == "appearance" {
      lightSwitch.setOn(!lightSwitch.isOn, animated: true)
      changeAppearance()
    } else {
      action?(key)
    }
  }
}
