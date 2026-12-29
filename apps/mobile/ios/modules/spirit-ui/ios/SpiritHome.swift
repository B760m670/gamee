import UIKit

enum HomePage: String {
  case contacts, calls, messages, settings

  var title: String {
    switch self {
    case .contacts: return "Контакты"
    case .calls: return "Звонки"
    case .messages: return "Чаты"
    case .settings: return "Настройки"
    }
  }
}

/// One UIKit surface inside each existing system tab. The outer navigation
/// controller remains the sole owner of push/pop and interactive dismissal.
final class SpiritHome: UIView, UITextFieldDelegate {
  let page: HomePage
  var action: ((String, String) -> Void)?
  var visible: (([String]) -> Void)?
  let navigation = UINavigationBar()
  let search = UISearchTextField()
  let feed: HomeFeed?
  let settings: HomeSettings?
  private let empty = UIStackView()
  private var previousRows: [HomeRow]?
  private var resetToken = 0

  init(page: HomePage) {
    self.page = page
    feed = page == .contacts || page == .messages ? HomeFeed() : nil
    settings = page == .settings ? HomeSettings() : nil
    super.init(frame: .zero)
    overrideUserInterfaceStyle = .dark
    backgroundColor = .black
    clipsToBounds = true
    if let settings {
      settings.action = { [weak self] key in self?.action?(key, "") }
      addSubview(settings.table)
    } else {
      setupNavigation()
      if let feed {
        feed.action = { [weak self] key, id in self?.action?(key, id) }
        feed.visible = { [weak self] ids in self?.visible?(ids) }
        addSubview(feed.table)
      }
      setupEmptyState()
    }
    if let table = settings?.table ?? feed?.table {
      table.contentInsetAdjustmentBehavior = .never
      table.automaticallyAdjustsScrollIndicatorInsets = false
    }
  }

  required init?(coder: NSCoder) { nil }

  private func setupNavigation() {
    let appearance = UINavigationBarAppearance()
    appearance.configureWithOpaqueBackground()
    appearance.backgroundColor = .black
    appearance.shadowColor = .clear
    navigation.standardAppearance = appearance
    navigation.scrollEdgeAppearance = appearance
    navigation.isTranslucent = false
    let item = UINavigationItem()
    let title = UILabel()
    title.text = page.title
    title.font = UIFontMetrics(forTextStyle: .title1).scaledFont(for: .systemFont(ofSize: 28, weight: .bold), maximumPointSize: 32)
    title.adjustsFontForContentSizeCategory = true
    title.accessibilityTraits = .header
    item.leftBarButtonItem = UIBarButtonItem(customView: title)
    func button(_ route: String, _ symbol: String, _ label: String) -> UIBarButtonItem {
      let b = UIBarButtonItem(image: UIImage(systemName: symbol), primaryAction: UIAction { [weak self] _ in
        self?.endEditing(true)
        self?.action?(route, "")
      })
      b.accessibilityIdentifier = route
      b.accessibilityLabel = label
      return b
    }
    var buttons = [UIBarButtonItem]()
    if page == .messages { buttons.append(button("newGroup", "person.2.badge.plus", "Создать группу")) }
    if page != .calls { buttons.append(button("qr", "qrcode", "Мой QR-код и сканер")) }
    item.rightBarButtonItems = buttons
    navigation.setItems([item], animated: false)
    addSubview(navigation)
    if page == .messages {
      search.placeholder = "@имя или ссылка SpiritChat"
      search.accessibilityLabel = "Поиск по имени или ссылке"
      search.autocapitalizationType = .none
      search.autocorrectionType = .no
      search.spellCheckingType = .no
      search.returnKeyType = .search
      search.clearButtonMode = .whileEditing
      search.delegate = self
      search.addAction(UIAction { [weak self] _ in
        guard let self else { return }
        self.action?("query", self.search.text ?? "")
      }, for: .editingChanged)
      addSubview(search)
    }
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    textField.resignFirstResponder()
    action?("submit", textField.text ?? "")
    return true
  }

  func textFieldShouldClear(_ textField: UITextField) -> Bool {
    action?("query", "")
    return true
  }

  func resetSearch(_ token: Int) {
    guard resetToken != token else { return }
    resetToken = token
    search.text = ""
    search.resignFirstResponder()
  }

  private func setupEmptyState() {
    empty.axis = .vertical
    empty.alignment = .center
    empty.spacing = 12
    let icon = page == .calls ? "phone" : page == .contacts ? "person.badge.plus" : "bubble.left.and.bubble.right"
    let image = UIImageView(image: UIImage(systemName: icon, withConfiguration: UIImage.SymbolConfiguration(pointSize: 42)))
    image.tintColor = .secondaryLabel
    empty.addArrangedSubview(image)
    func label(_ text: String, _ style: UIFont.TextStyle) {
      let l = UILabel()
      l.font = .preferredFont(forTextStyle: style)
      l.textColor = style == .headline ? .label : .secondaryLabel
      l.adjustsFontForContentSizeCategory = true
      l.text = text
      l.textAlignment = .center
      l.numberOfLines = 0
      empty.addArrangedSubview(l)
    }
    switch page {
    case .contacts: label("Пока нет контактов", .headline)
    case .messages:
      label("Начните переписку", .headline)
      label("Найдите собеседника по имени или ссылке", .subheadline)
    case .calls: label("Звонки пока недоступны", .body)
    case .settings: return
    }
    if page != .calls {
      let button = UIButton(type: .system)
      button.setTitle(page == .contacts ? "Добавить по QR-коду" : "Открыть QR-код", for: .normal)
      button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      button.addAction(UIAction { [weak self] _ in
        self?.endEditing(true)
        self?.action?("qr", "")
      }, for: .touchUpInside)
      empty.addArrangedSubview(button)
    }
    addSubview(empty)
  }

  func render(rows: [HomeRow], profile: HomeProfile, searching: Bool, reset: Int) {
    settings?.render(profile)
    if let feed {
      feed.table.isHidden = searching
      empty.isHidden = searching || !rows.isEmpty
      if rows != previousRows {
        previousRows = rows
        feed.update(rows)
      }
      feed.reportVisible()
    }
    resetSearch(reset)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    feed?.reportVisible()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    let top: CGFloat = page == .messages ? 112 : page == .settings ? 0 : 56
    navigation.frame = CGRect(x: 0, y: 6, width: width, height: 44)
    search.frame = CGRect(x: 16, y: 62, width: max(0, width - 32), height: 38)
    let area = CGRect(x: 0, y: top, width: width, height: max(0, bounds.height - top))
    let bottom = max(safeAreaInsets.bottom, 80)
    if let table = settings?.table ?? feed?.table {
      table.frame = area
      if table.contentInset.bottom != bottom {
        table.contentInset.bottom = bottom
        table.verticalScrollIndicatorInsets.bottom = bottom
      }
    }
    settings?.resizeHeader()
    if empty.superview != nil {
      let w = max(0, width - 44)
      let h = empty.systemLayoutSizeFitting(CGSize(width: w, height: 0),
        withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
      empty.frame = CGRect(x: 22, y: top + max(6, (area.height - bottom - h) * 0.42), width: w, height: h)
    }
  }
}
