import UIKit

/// Chronological rows, bottom aligned. Keep an actual visible message as the
/// scroll anchor across history loads, deletions, rotations and keyboard changes.
final class ChatTimeline: UIView, UITableViewDelegate, UITableViewDataSource {
  let table = UITableView(frame: .zero, style: .plain)
  let jump = UIButton(type: .custom)
  private let empty = UILabel()
  private let measure = UILabel()
  private var rows = [ChatRow]()
  private var layouts = [BubbleLayout]()
  private var ready = false
  private var updating = false
  private var more = false
  private var newer = false
  private var jumpPending = false
  private var requestedAfter: String?
  private var requestedBefore: String?
  private var playing = ""
  private var allowDelete = false
  var action: ((String, String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemBackground
    table.backgroundColor = .systemBackground
    table.separatorStyle = .none
    table.keyboardDismissMode = .interactive
    table.contentInsetAdjustmentBehavior = .never
    table.estimatedRowHeight = 0
    table.allowsSelection = false
    table.register(ChatBubble.self, forCellReuseIdentifier: "message")
    table.delegate = self
    table.dataSource = self
    measure.font = .preferredFont(forTextStyle: .body)
    measure.numberOfLines = 0
    measure.lineBreakMode = .byWordWrapping
    empty.text = "Нет сообщений. Напишите первым!"
    empty.textColor = .secondaryLabel
    empty.font = .preferredFont(forTextStyle: .subheadline)
    empty.adjustsFontForContentSizeCategory = true
    empty.numberOfLines = 0
    empty.textAlignment = .center
    empty.isHidden = true
    jump.backgroundColor = .secondarySystemBackground
    jump.tintColor = .systemBlue
    jump.layer.cornerRadius = 22
    jump.layer.borderColor = UIColor(white: 0.5, alpha: 0.27).cgColor
    jump.layer.borderWidth = 0.5
    jump.setImage(UIImage(systemName: "arrow.down", withConfiguration: UIImage.SymbolConfiguration(weight: .semibold)), for: .normal)
    jump.accessibilityLabel = "К последнему сообщению"
    jump.addTarget(self, action: #selector(showLatestMessage), for: .touchUpInside)
    jump.isHidden = true
    for v in [table, empty, jump] { addSubview(v) }
  }

  required init?(coder: NSCoder) { nil }

  private var bottom: CGFloat {
    max(-table.contentInset.top, table.contentSize.height + table.contentInset.bottom - table.bounds.height)
  }

  private struct Anchor {
    let id: String
    let offset: CGFloat
    let previous: CGFloat
  }

  private func anchor(evenAtBottom: Bool = false) -> Anchor? {
    guard table.bounds.height > 0, evenAtBottom || bottom - table.contentOffset.y > 28,
          let path = table.indexPathsForVisibleRows?.min(), rows.indices.contains(path.row) else { return nil }
    return Anchor(id: rows[path.row].id, offset: table.rectForRow(at: path).minY - table.contentOffset.y,
                  previous: table.contentOffset.y)
  }

  private func restore(_ position: Anchor?) {
    table.layoutIfNeeded()
    table.contentInset = UIEdgeInsets(top: max(8, table.bounds.height - table.contentSize.height - 8), left: 0, bottom: 8, right: 0)
    var next = bottom
    if let position {
      if let index = rows.firstIndex(where: { $0.id == position.id }) {
        next = table.rectForRow(at: IndexPath(row: index, section: 0)).minY - position.offset
      } else {
        next = position.previous
      }
    }
    if position == nil, !rows.isEmpty, table.bounds.height > 0 {
      // UITableView may still have the previous contentSize on the frame
      // in which rows change. Target the actual last row before aligning
      // the bottom inset, even if the user was reading far up the thread.
      let end = IndexPath(row: rows.count - 1, section: 0)
      table.scrollToRow(at: end, at: .bottom, animated: false)
      table.layoutIfNeeded()
      next = bottom
    }
    table.setContentOffset(CGPoint(x: 0, y: max(-table.contentInset.top, min(next, bottom))), animated: false)
    table.layoutIfNeeded()
    updating = false
    updateScrollControls()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    empty.frame = bounds.insetBy(dx: 20, dy: 8)
    jump.frame = CGRect(x: bounds.width - 56, y: bounds.height - 56, width: 44, height: 44)
    guard table.bounds.size != bounds.size else { return }
    let position = anchor()
    updating = true
    let changed = table.bounds.width != bounds.width
    table.frame = bounds
    if changed { rebuild() }
    restore(position)
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
      let position = anchor()
      updating = true
      measure.font = .preferredFont(forTextStyle: .body)
      rebuild()
      restore(position)
    }
  }

  private func layout(for index: Int) -> BubbleLayout {
    let row = rows[index]
    let next = index + 1
    let tail = next == rows.count || rows[next].outgoing != row.outgoing ||
      !rows[next].day.isEmpty || rows[next].sender != row.sender
    return BubbleLayout(row: row, width: table.bounds.width, measure: measure, tail: tail)
  }

  private func rebuild() {
    layouts = rows.indices.map { layout(for: $0) }
    table.reloadData()
  }

  func render(_ items: [ChatRow], ready: Bool, more: Bool, newer: Bool = false, playing: String, allowDelete: Bool) {
    let wasReady = self.ready
    self.ready = ready
    let paging = self.newer || newer
    let jumpToEnd = !newer && (jumpPending ||
      (self.newer && !items.contains { $0.id == rows.last?.id }))
    if !newer { jumpPending = false }
    if items.last?.id != rows.last?.id || !newer { requestedAfter = nil }
    self.newer = newer
    self.more = more
    self.playing = playing
    self.allowDelete = allowDelete
    empty.isHidden = !ready || !items.isEmpty
    if items.first?.id != rows.first?.id || !more { requestedBefore = nil }
    // A receipt or playback change never changes geometry or recycles a cell.
    let sameLayout = items.count == rows.count && zip(items, rows).allSatisfy { a, b in
      a.id == b.id && a.text == b.text && a.outgoing == b.outgoing &&
        a.day == b.day && a.kind == b.kind && a.sender == b.sender
    }
    if sameLayout {
      rows = items
      for case let cell as ChatBubble in table.visibleCells {
        if let index = table.indexPath(for: cell)?.row { bind(cell, index: index) }
      }
      updateScrollControls()
      return
    }

    let appended = !paging && wasReady && ready && (rows.isEmpty ||
      (items.last?.id != rows.last?.id && items.contains { $0.id == rows.last?.id }))
    let latest = jumpToEnd || (appended && items.last?.outgoing == true)
    let position = latest ? nil : anchor(evenAtBottom: paging)
    updating = true
    let simpleAppend = items.count == rows.count + 1 && items.dropLast().elementsEqual(rows)
    rows = items
    if simpleAppend && items.count > 1 && table.window != nil && table.bounds.width > 0 {
      // Retain all the measured heights except the last pair. Commit the
      // new row count synchronously before restoring the scroll position.
      // UIKit may defer completion even for batch inserts with no animation.
      let end = rows.count - 1
      if end > 0 { layouts[end - 1] = layout(for: end - 1) }
      layouts.append(layout(for: end))
      table.reloadData()
    } else {
      rebuild()
    }
    restore(position)
    if appended && position == nil && !items.isEmpty {
      (table.cellForRow(at: IndexPath(row: items.count - 1, section: 0)) as? ChatBubble)?.arrive()
    }
  }

  @objc private func showLatestMessage() {
    if newer, let id = rows.last?.id {
      jumpPending = true
      action?("latest", id)
      return
    }
    table.setContentOffset(CGPoint(x: 0, y: bottom), animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) { updateScrollControls() }

  private func updateScrollControls() {
    guard !updating, table.bounds.height > 0 else { return }
    jump.isHidden = !newer && bottom - table.contentOffset.y < 90
    if ready, newer, bottom - table.contentOffset.y < 200, let last = rows.last?.id,
       requestedAfter != last {
      requestedAfter = last
      action?("newer", last)
      return
    }
    guard ready, more, table.contentOffset.y + table.contentInset.top < 200,
          let first = rows.first?.id, requestedBefore != first else { return }
    requestedBefore = first
    action?("older", first)
  }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }

  func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
    layouts[indexPath.row].height
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "message", for: indexPath) as! ChatBubble
    bind(cell, index: indexPath.row)
    return cell
  }

  private func bind(_ cell: ChatBubble, index: Int) {
    let row = rows[index]
    cell.show(row, layout: layouts[index], font: measure.font, playing: playing == row.id, allowDelete: allowDelete)
    cell.action = { [weak self] key, id in self?.action?(key, id) }
  }
}
