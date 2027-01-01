import UIKit

// Only synthetic rows. Run on a disposable simulator, without the P2P node,
// access to real accounts or a React Native runtime.
@main
final class SmokeApp: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                   options: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: session.role)
    config.delegateClass = SmokeScene.self
    return config
  }
}

final class SmokeScene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private let tabs = UITabBarController()
  private let pages = [HomePage.contacts, .calls, .messages, .settings].map { SpiritHome(page: $0) }
  private var last = ""
  private var progress = ""
  private func step(_ value: String) {
    progress += value + "\n"
    try! progress.write(to: documents.appendingPathComponent("steps"), atomically: true, encoding: .utf8)
  }
  private var visible = Set<String>()

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let windowScene = scene as? UIWindowScene else { return }
    step("Scene ready")
    let w = UIWindow(windowScene: windowScene)
    w.overrideUserInterfaceStyle = .dark
    w.backgroundColor = .systemBackground
    let symbols = ["person.2", "phone", "bubble.left", "gearshape"]
    tabs.viewControllers = pages.enumerated().map { index, home in
      let controller = UIViewController()
      controller.tabBarItem = UITabBarItem(title: home.page.title, image: UIImage(systemName: symbols[index]), tag: index)
      controller.view.backgroundColor = .systemBackground
      home.translatesAutoresizingMaskIntoConstraints = false
      controller.view.addSubview(home)
      NSLayoutConstraint.activate([
        home.topAnchor.constraint(equalTo: controller.view.safeAreaLayoutGuide.topAnchor),
        home.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
        home.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
        home.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
      ])
      home.action = { [weak self] key, id in self?.last = key + "/" + id }
      return controller
    }
    tabs.selectedIndex = 2
    let chats = pages[2]
    chats.visible = { [weak self] ids in self?.visible = Set(ids) }
    chats.render(rows: [
      HomeRow(kind: "requests", id: "inbox", title: "Запросы на переписку", time: "2"),
      HomeRow(kind: "group", id: "team", title: "Друзья"),
      HomeRow(kind: "chat", id: "test", title: "@alex", subtitle: "Привет! Как дела?", time: "12:04", initials: "А"),
      HomeRow(kind: "chat", id: "check", title: "@daria", subtitle: "Увидимся завтра", time: "11:42", initials: "Д"),
    ], profile: HomeProfile(), searching: false, reset: 0)
    pages[3].render(rows: [], profile: HomeProfile(name: "Александр", fingerprint: "1234 5678 9012",
      username: "alexander", accounts: 2), searching: false, reset: 0)
    w.rootViewController = tabs
    w.makeKeyAndVisible()
    window = w
    step("Window visible")
    awaitInbox(attempt: 0)
  }

  private func awaitInbox(attempt: Int) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      if self.visible == ["test", "check"] && self.pages[2].window != nil {
        self.exerciseInbox()
      } else {
        self.step("Waiting for inbox, visible peers: " + String(self.visible.count))
        precondition(attempt < 30)
        self.awaitInbox(attempt: attempt + 1)
      }
    }
  }

  private func exerciseInbox() {
    let home = pages[2], feed = home.feed!
    step("Checking rows")
    precondition(visible == ["test", "check"])
    precondition(feed.table.numberOfRows(inSection: 0) == 4)
    for (index, route) in ["requests/inbox", "group/team", "chat/test"].enumerated() {
      feed.tableView(feed.table, didSelectRowAt: IndexPath(row: index, section: 0))
      precondition(last == route)
    }
    precondition(feed.tableView(feed.table, trailingSwipeActionsConfigurationForRowAt: IndexPath(row: 0, section: 0)) == nil)
    precondition(feed.tableView(feed.table, trailingSwipeActionsConfigurationForRowAt: IndexPath(row: 2, section: 0))?.performsFirstActionWithFullSwipe == false)
    step("Inbox snapshot")
    snapshot("inbox", home: home)
    step("Search")
    home.search.text = "alexander"
    home.search.sendActions(for: .editingChanged)
    precondition(last == "query/alexander")
    _ = home.textFieldShouldReturn(home.search)
    precondition(last == "submit/alexander")
    step("Directory")
    let matches = [
      HomeRow(kind: "section", id: "exact", title: "ПО ИМЕНИ"),
      HomeRow(kind: "found", id: "alex", title: "@alexander", subtitle: "1234 5678 9012", initials: "А"),
      HomeRow(kind: "section", id: "local", title: "НА УСТРОЙСТВЕ"),
      HomeRow(kind: "saved", id: "alex2", title: "@alexander22", subtitle: "1234 0123 4567", initials: "А"),
      HomeRow(kind: "room", id: "garden", title: "Alexander Garden", subtitle: "Группа"),
    ]
    home.render(rows: matches, profile: HomeProfile(), searching: false, reset: 0, directoryQuery: "alexander")
    feed.table.layoutIfNeeded()
    snapshot("search", home: home)
    window!.overrideUserInterfaceStyle = .light
    snapshot("search-light", home: home)
    precondition(home.traitCollection.userInterfaceStyle == .light)
    window!.overrideUserInterfaceStyle = .dark
    let hit = IndexPath(row: 1, section: 0)
    feed.tableView(feed.table, didSelectRowAt: hit)
    precondition(last == "found/alex")
    precondition(feed.tableView(feed.table, trailingSwipeActionsConfigurationForRowAt: hit) == nil)
    home.search.text = "other"
    home.search.sendActions(for: .editingChanged)
    feed.tableView(feed.table, didSelectRowAt: hit)
    precondition(last == "query/other" && !feed.table.isUserInteractionEnabled)
    home.render(rows: [HomeRow(kind: "note", id: "wait", title: "Идёт поиск…", busy: true),
                       HomeRow(kind: "button", id: "network", title: "Проверить подключение")],
                profile: HomeProfile(), searching: false, reset: 0, directoryQuery: "other")
    precondition(feed.table.isUserInteractionEnabled)
    feed.tableView(feed.table, didSelectRowAt: IndexPath(row: 0, section: 0))
    precondition(last == "query/other")
    feed.tableView(feed.table, didSelectRowAt: hit)
    precondition(last == "button/network")
    home.render(rows: [], profile: HomeProfile(), searching: true, reset: 0)
    precondition(feed.table.isHidden)
    home.render(rows: [], profile: HomeProfile(), searching: false, reset: 1)
    precondition(home.search.text == "" && !feed.table.isHidden && feed.table.numberOfRows(inSection: 0) == 0)
    step("Contacts")
    let contacts = pages[0]
    contacts.render(rows: [HomeRow(kind: "contact", id: "test", title: "@alex")],
                    profile: HomeProfile(), searching: false, reset: 0)
    tabs.selectedIndex = 0
    contacts.feed!.tableView(contacts.feed!.table, didSelectRowAt: IndexPath(row: 0, section: 0))
    precondition(last == "contact/test")
    tabs.selectedIndex = 1
    precondition(pages[1].page == .calls)
    tabs.selectedIndex = 3
    step("Settings tab")
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.exerciseSettings() }
  }

  private func exerciseSettings() {
    let home = pages[3], settings = home.settings!
    step("Checking settings")
    precondition(settings.table.numberOfSections == 2)
    for (i, names) in [["photo", "username", "accounts"], ["privacy", "appearance", "network"]].enumerated() {
      for (j, name) in names.enumerated() {
        let path = IndexPath(row: j, section: i)
        step(name)
        precondition(settings.table.cellForRow(at: path)?.accessibilityIdentifier == name)
        settings.tableView(settings.table, didSelectRowAt: path)
        precondition(last == (name == "appearance" ? "light/" : name + "/"))
      }
    }
    for id in ["edit", "qr", "photo"] {
      let button = settings.header.subviews.first { $0.accessibilityIdentifier == id } as! UIButton
      button.sendActions(for: .touchUpInside)
      precondition(last == id + "/")
    }
    step("Settings snapshot")
    let switchPath = IndexPath(row: 1, section: 1)
    let toggle = settings.table.cellForRow(at: switchPath)!.accessoryView as! UISwitch
    precondition(toggle.isOn)
    window!.overrideUserInterfaceStyle = .light
    snapshot("settings-light", home: home)
    toggle.setOn(false, animated: false)
    toggle.sendActions(for: .valueChanged)
    precondition(last == "dark/")
    window!.overrideUserInterfaceStyle = .dark
    snapshot("settings", home: home)
    last = ""
    settings.render(HomeProfile(name: "Новый аккаунт", uploading: true))
    settings.tableView(settings.table, didSelectRowAt: IndexPath(row: 0, section: 0))
    precondition(last.isEmpty)
    step("Thumbnail")
    checkAvatarSource()
    step("Request preview and consent")
    exerciseRequests()
    step("Conversation")
    exerciseChat()
    step("Done")
    try! "PASS".write(to: documents.appendingPathComponent("result"), atomically: true, encoding: .utf8)
  }

  private func exerciseRequests() {
    let controller = UIViewController()
    let home = SpiritHome(page: .requests)
    let feed = home.feed!
    controller.view.backgroundColor = .systemBackground
    controller.view.addSubview(home)
    home.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      home.topAnchor.constraint(equalTo: controller.view.safeAreaLayoutGuide.topAnchor),
      home.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
      home.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
      home.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
    ])
    window!.rootViewController = controller
    window!.layoutIfNeeded()
    controller.view.layoutIfNeeded()
    var events = [String]()
    home.action = { events.append($0 + "/" + $1) }
    var rows = [
      HomeRow(kind: "note", id: "info", title: "Запрос можно открыть до принятия.",
              subtitle: "В списке чатов он появится только после вашего согласия."),
      HomeRow(kind: "pending", id: "a", title: "@daria", subtitle: "Привет! Ты на связи?", time: "11:26", initials: "Д"),
      HomeRow(kind: "pending", id: "b", title: "1234 5678 9012", subtitle: "Встречаемся завтра в парке?", time: "Вчера"),
    ]
    home.render(rows: rows, profile: HomeProfile(), searching: false, reset: 0)
    feed.table.layoutIfNeeded()
    snapshot("requests", home: home)
    let path = IndexPath(row: 1, section: 0)
    let cell = feed.table.cellForRow(at: path) as! RequestCell
    feed.tableView(feed.table, didSelectRowAt: path)
    precondition(events == ["pending/a"])
    precondition(feed.tableView(feed.table, trailingSwipeActionsConfigurationForRowAt: path) == nil)
    cell.options.sendActions(for: .touchUpInside)
    cell.accept.sendActions(for: .touchUpInside)
    precondition(events == ["pending/a", "options/a", "accept/a"])
    rows[1].busy = true
    home.render(rows: rows, profile: HomeProfile(), searching: false, reset: 0)
    feed.table.layoutIfNeeded()
    feed.tableView(feed.table, didSelectRowAt: path)
    cell.accept.sendActions(for: .touchUpInside)
    home.render(rows: [], profile: HomeProfile(), searching: false, reset: 0)
    cell.options.sendActions(for: .touchUpInside)
    precondition(events.count == 3 && feed.table.numberOfRows(inSection: 0) == 0)
  }

  private func checkAvatarSource() {
    precondition(HomeAvatar.thumbnail("https://example.invalid/avatar") == nil)
    let fm = FileManager.default
    let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let blobs = base.appendingPathComponent("Blobs", isDirectory: true)
    try! fm.createDirectory(at: blobs, withIntermediateDirectories: true)
    let file = blobs.appendingPathComponent(String(repeating: "a", count: 64))
    let outside = documents.appendingPathComponent(file.lastPathComponent)
    let png = UIGraphicsImageRenderer(size: CGSize(width: 350, height: 350)).pngData { context in
      UIColor.green.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 350, height: 350))
    }
    try! png.write(to: file)
    try! png.write(to: outside)
    precondition(HomeAvatar.thumbnail(file.absoluteString)?.width == 320)
    precondition(HomeAvatar.thumbnail(outside.absoluteString) == nil)
    try! fm.removeItem(at: file)
    try! fm.createSymbolicLink(at: file, withDestinationURL: outside)
    precondition(HomeAvatar.thumbnail(file.absoluteString) == nil)
  }

  private var documents: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }
  private func snapshot(_ name: String, home: SpiritHome) {
    let window = self.window!
    precondition(home.window === window && home.bounds.width > 300)
    let image = UIGraphicsImageRenderer(bounds: window.bounds).pngData { _ in
      window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
    }
    try! image.write(to: documents.appendingPathComponent(name + ".png"))
  }
}
