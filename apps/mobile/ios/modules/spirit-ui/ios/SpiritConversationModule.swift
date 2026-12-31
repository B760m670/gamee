import UIKit
@preconcurrency import ExpoModulesCore

private struct MessageInput: Record {
  @Field var id = ""
  @Field var text = ""
  @Field var time = ""
  @Field var day = ""
  @Field var outgoing = false
  @Field var status = ""
  @Field var detail = ""
  @Field var kind = "text"
  @Field var preview = ""
  @Field var duration = ""
  @Field var sender = ""

  var row: ChatRow {
    ChatRow(id: id, text: text, time: time, day: day, outgoing: outgoing, status: status,
            detail: detail, kind: kind, preview: preview, duration: duration, sender: sender)
  }
}

public final class SpiritTimelineModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpiritTimeline")
    View(SpiritTimelineView.self) {
      Events("onMessageAction")
      Prop("rows") { (view, items: [MessageInput]) in view.items = items.map { $0.row } }
      Prop("ready") { (view, value: Bool) in view.ready = value }
      Prop("more") { (view, value: Bool) in view.more = value }
      Prop("newer") { (view, value: Bool) in view.newer = value }
      Prop("playing") { (view, value: String) in view.playing = value }
      Prop("allowDelete") { (view, value: Bool) in view.allowDelete = value }
      OnViewDidUpdateProps { (view: SpiritTimelineView) in view.refresh() }
    }
  }
}

public class SpiritTimelineView: ExpoView {
  let onMessageAction = EventDispatcher()
  var items = [ChatRow]()
  var ready = false
  var more = false
  var newer = false
  var playing = ""
  var allowDelete = false
  private let timeline = ChatTimeline()

  func refresh() {
    if timeline.superview == nil {
      timeline.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      timeline.frame = bounds
      timeline.action = { [weak self] key, id in self?.onMessageAction(["key": key, "id": id]) }
      addSubview(timeline)
    }
    timeline.render(items, ready: ready, more: more, newer: newer, playing: playing, allowDelete: allowDelete)
  }
}

public final class SpiritComposerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpiritComposer")
    View(SpiritComposerView.self) {
      Events("onComposerAction", "onComposerHeight")
      Prop("recording") { (view, value: Bool) in view.bar.isRecording = value }
      Prop("canRecord") { (view, value: Bool) in view.bar.canRecord = value }
      OnViewDidUpdateProps { (view: SpiritComposerView) in view.refresh() }
    }
  }
}

public class SpiritComposerView: ExpoView {
  let onComposerAction = EventDispatcher()
  let onComposerHeight = EventDispatcher()
  let bar = ChatComposer()

  func refresh() {
    if bar.superview == nil {
      bar.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      bar.frame = bounds
      bar.action = { [weak self] key, value in self?.onComposerAction(["key": key, "value": value]) }
      bar.resize = { [weak self] height in self?.onComposerHeight(["height": height]) }
      addSubview(bar)
    }
    bar.updateControls()
  }
}
