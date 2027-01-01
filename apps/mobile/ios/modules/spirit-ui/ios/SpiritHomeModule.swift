import UIKit
@preconcurrency import ExpoModulesCore

private struct RowInput: Record {
  @Field var kind = ""
  @Field var id = ""
  @Field var title = ""
  @Field var subtitle = ""
  @Field var time = ""
  @Field var avatar = ""
  @Field var initials = ""
  @Field var busy = false

  var row: HomeRow {
    HomeRow(kind: kind, id: id, title: title, subtitle: subtitle, time: time, avatar: avatar, initials: initials, busy: busy)
  }
}

private struct ProfileInput: Record {
  @Field var name = ""
  @Field var username = ""
  @Field var fingerprint = ""
  @Field var avatar = ""
  @Field var accounts = 0
  @Field var uploading = false
  @Field var error = ""
  @Field var light = false

  var profile: HomeProfile {
    HomeProfile(name: name, fingerprint: fingerprint, username: username, avatar: avatar,
                accounts: accounts, uploading: uploading, error: error, light: light)
  }
}

public final class SpiritHomeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpiritHome")
    Constant("directoryVersion") { 1 }
    View(SpiritHomeView.self) {
      Events("onRoute", "onPeers")
      Prop("page") { (view, page: String) in view.page = HomePage(rawValue: page) }
      Prop("rows") { (view, rows: [RowInput]) in view.rows = rows.map { $0.row } }
      Prop("profile") { (view, input: ProfileInput) in view.profile = input.profile }
      Prop("directoryQuery") { (view, value: String) in view.directoryQuery = value }
      Prop("searching") { (view, value: Bool) in view.searching = value }
      Prop("resetToken") { (view, value: Int) in view.resetToken = value }
      OnViewDidUpdateProps { (view: SpiritHomeView) in view.updateHome() }
    }
  }
}

public class SpiritHomeView: ExpoView {
  let onRoute = EventDispatcher()
  let onPeers = EventDispatcher()
  var rows = [HomeRow]()
  var profile = HomeProfile()
  var page: HomePage?
  var searching = false
  var directoryQuery = ""
  var resetToken = 0
  private var surface: SpiritHome?

  func updateHome() {
    guard let page else { return }
    if surface?.page != page {
      surface?.removeFromSuperview()
      let home = SpiritHome(page: page)
      home.frame = bounds
      home.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      home.action = { [weak self] key, id in self?.onRoute(["key": key, "id": id]) }
      home.visible = { [weak self] peers in self?.onPeers(["ids": peers]) }
      addSubview(home)
      surface = home
    }
    surface?.render(rows: rows, profile: profile, searching: searching, reset: resetToken, directoryQuery: directoryQuery)
  }
}
