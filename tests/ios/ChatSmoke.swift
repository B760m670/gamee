import UIKit

extension SmokeScene {
  func exerciseChat() {
    let controller = UIViewController()
    controller.view.backgroundColor = .systemBackground
    controller.title = "@alex"
    let navigation = UINavigationController(rootViewController: controller)
    let w = window!
    w.rootViewController = navigation
    let chat = ChatTimeline()
    let bar = ChatComposer()
    let view = controller.view!
    for surface in [chat, bar] {
      surface.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(surface)
    }
    let barHeight = bar.heightAnchor.constraint(equalToConstant: 50)
    NSLayoutConstraint.activate([
      chat.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      chat.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      chat.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      chat.bottomAnchor.constraint(equalTo: bar.topAnchor),
      bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      bar.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      barHeight
    ])
    var events = [String]()
    var heights = [CGFloat]()
    bar.resize = { heights.append($0) }
    bar.action = { events.append($0 + "/" + $1) }
    w.layoutIfNeeded()
    view.layoutIfNeeded()
    bar.layoutIfNeeded()
    precondition(chat.table.bounds.height > 100 && bar.bounds.width > 300)
    let initial = heights.last!
    bar.input.text = "   "
    bar.textViewDidChange(bar.input)
    precondition(bar.primary.accessibilityLabel == "Голосовое сообщение")
    bar.input.text = "Первая\nВторая\nТретья"
    bar.textViewDidChange(bar.input)
    precondition(heights.last! > initial && events.isEmpty)
    bar.primary.sendActions(for: .touchUpInside)
    precondition(events == ["send/Первая\nВторая\nТретья"] && bar.input.text.isEmpty && heights.last == initial)
    bar.attach.sendActions(for: .touchUpInside)
    bar.primary.sendActions(for: .touchDown)
    bar.isRecording = true
    bar.primary.sendActions(for: .touchCancel)
    bar.isRecording = false
    bar.primary.sendActions(for: .touchDown)
    bar.primary.sendActions(for: .touchUpInside)
    precondition(Array(events.suffix(5)) == ["attach/", "start/", "cancel/", "start/", "stop/"])
    precondition(ChatPreview.thumbnail("https://example.invalid/bad.mov", video: true) == nil)
    precondition(ChatPreview.thumbnail("file:///etc/hosts", video: false) == nil)
    var rows = (0..<80).map { ChatRow(id: String($0), text: "Сообщение \($0)", time: "09:00", outgoing: $0 % 2 == 0) }
    var actions = [String]()
    chat.action = { actions.append($0 + "/" + $1) }
    func render(more: Bool = false) {
      chat.render(rows, ready: true, more: more, playing: "", allowDelete: true)
      chat.layoutIfNeeded()
    }
    let table = chat.table
    func checkTail(_ index: Int, line: UInt = #line) {
      table.layoutIfNeeded()
      let visible = table.indexPathsForVisibleRows?.map { $0.row } ?? []
      let rect = table.rectForRow(at: IndexPath(row: index, section: 0))
      let gap = table.bounds.maxY - rect.maxY
      precondition(visible.contains(index) && chat.jump.isHidden && abs(gap - 8) < 1,
                   "Expected last row \(index), visible \(visible), gap \(gap), jump hidden \(chat.jump.isHidden), size \(table.contentSize), bounds \(table.bounds)", line: line)
    }
    render(more: true)
    checkTail(79)
    table.contentOffset.y = 110
    precondition(actions == ["older/0"])
    let path = table.indexPathsForVisibleRows!.first!
    let original = table.rectForRow(at: path).minY - table.contentOffset.y
    rows.insert(ChatRow(id: "-1", text: "Начало", time: "08:00"), at: 0)
    render()
    rows.append(ChatRow(id: "80", text: "Ещё одно сообщение", time: "09:15"))
    render()
    precondition(!chat.jump.isHidden)
    barHeight.constant += 52
    view.layoutIfNeeded()
    let shifted = IndexPath(row: path.row + 1, section: 0)
    precondition(abs(table.rectForRow(at: shifted).minY - table.contentOffset.y - original) < 1)
    let cell = table.cellForRow(at: shifted)!
    rows[1].status = "peerAccepted"
    render()
    precondition(table.cellForRow(at: shifted) === cell)
    rows.removeLast()
    render()
    precondition(!chat.jump.isHidden && table.numberOfRows(inSection: 0) == 81)
    rows.append(ChatRow(id: "mine", text: "Ответ", time: "09:16", outgoing: true, status: "queued"))
    render()
    checkTail(81)
    // A window containing older messages must page forwards near its end
    // and jump straight back to the real tail on an explicit button tap.
    table.contentOffset.y = 280
    chat.render(rows, ready: true, more: false, newer: true, playing: "", allowDelete: true)
    table.contentOffset.y = table.contentSize.height - table.bounds.height
    precondition(actions.last == "newer/mine")
    chat.jump.sendActions(for: .touchUpInside)
    precondition(actions.last == "latest/mine")
    rows.append(ChatRow(id: "last", text: "Последнее", time: "09:17"))
    render()
    checkTail(82)
    rows = []
    render()
    precondition(table.numberOfRows(inSection: 0) == 0)
    barHeight.constant = initial
    view.layoutIfNeeded()
    rows = [
      ChatRow(id: "1", text: "Ты уже на месте?", time: "18:10", day: "Вчера"),
      ChatRow(id: "2", text: "Да, только вышел из поезда. Здесь ещё светло!", time: "18:12", outgoing: true, status: "peerAccepted"),
      ChatRow(id: "3", text: "Доброе утро! ☀️", time: "09:07", day: "Сегодня"),
      ChatRow(id: "4", text: "Во сколько встречаемся?", time: "09:08"),
      ChatRow(id: "5", text: "Давай в 11 у входа в парк", time: "09:10", outgoing: true, status: "sent"),
      ChatRow(id: "6", text: "Голосовое сообщение", time: "09:11", kind: "voice", duration: "0:12"),
      ChatRow(id: "7", text: "До встречи!", time: "09:12", outgoing: true, status: "queued")
    ]
    render()
    for width: CGFloat in [320, 393, 820] {
      let label = UILabel()
      label.font = .preferredFont(forTextStyle: .body)
      label.numberOfLines = 0
      for row in rows + [ChatRow(id: "8", text: String(repeating: "длинный текст ", count: 60), time: "10:00")] {
        let layout = BubbleLayout(row: row, width: width, measure: label, tail: true)
        precondition(layout.bubble.maxX <= width && layout.bubble.minX >= 0)
        precondition(layout.body.maxY <= layout.bubble.height && layout.body.maxX <= layout.bubble.width)
      }
    }
    bar.input.text = "До встречи!"
    bar.textViewDidChange(bar.input)
    let png = UIGraphicsImageRenderer(bounds: w.bounds).pngData { _ in
      w.drawHierarchy(in: w.bounds, afterScreenUpdates: true)
    }
    let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    try! png.write(to: base.appendingPathComponent("conversation.png"))
    w.overrideUserInterfaceStyle = .light
    let light = UIGraphicsImageRenderer(bounds: w.bounds).pngData { _ in
      w.drawHierarchy(in: w.bounds, afterScreenUpdates: true)
    }
    try! light.write(to: base.appendingPathComponent("conversation-light.png"))
    precondition(chat.traitCollection.userInterfaceStyle == .light && bar.input.text == "До встречи!")
    precondition(bar.input.textColor?.resolvedColor(with: bar.traitCollection) == UIColor.label.resolvedColor(with: bar.traitCollection))
    w.overrideUserInterfaceStyle = .dark
  }
}
