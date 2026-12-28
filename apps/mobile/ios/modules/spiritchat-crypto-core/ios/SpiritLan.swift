import Foundation
import UIKit

/// Bonjour works through the system daemon, including on iOS builds without
/// the entitlement for sending arbitrary multicast. All callbacks use main.
final class SpiritLan: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
  static let shared = SpiritLan()
  private let type = "_spirit-v1._tcp."
  private var browser: NetServiceBrowser?
  private var published: [NetService] = []
  private var pending: [String: NetService] = [:]
  private var ports: [String: Int32] = [:]
  private var refreshAt: TimeInterval = 0

  // Keep the Bonjour service on the port of the actual IPv4 listener.
  // Dual-stack listeners can have different ephemeral ports.
  static func port(_ addresses: [String]) -> Int32? {
    for address in addresses.sorted(by: { $0.hasPrefix("/ip4/") && !$1.hasPrefix("/ip4/") }) {
      let fields = address.split(separator: "/")
      guard fields.count == 4, ["ip4", "ip6"].contains(String(fields[0])),
            fields[1] != "127.0.0.1", fields[1] != "::1", fields[2] == "tcp",
            let port = Int32(fields[3]), (1024...65535).contains(port) else { continue }
      return port
    }
    return nil
  }

  private var onHint: ((String) -> Void)?

  @MainActor func maintain(_ addresses: [String: [String]], receive: @escaping (String) -> Void) {
    onHint = receive
    var listeners: [String: Int32] = [:]
    if UIApplication.shared.applicationState == .active {
      listeners = addresses.compactMapValues(Self.port)
    }
    let now = ProcessInfo.processInfo.systemUptime
    if listeners == ports && (listeners.isEmpty || now < refreshAt) { return }
    browser?.stop()
    browser = nil
    pending.values.forEach { $0.delegate = nil; $0.stop() }
    pending.removeAll()
    if ports != listeners {
      published.forEach { $0.stop() }
      published.removeAll()
      ports = listeners
      for (peer, port) in ports {
        let service = NetService(domain: "local.", type: type, name: "s1-" + peer, port: port)
        service.publish()
        published.append(service)
      }
    }
    guard !ports.isEmpty else { return }
    refreshAt = now + 75
    let next = NetServiceBrowser()
    browser = next
    next.delegate = self
    next.searchForServices(ofType: type, inDomain: "local.")
  }

  func netServiceBrowser(_ sender: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    guard browser === sender, pending.count < 16, pending[service.name] == nil,
          service.name.utf8.count == 55, service.name.hasPrefix("s1-12D3Koo"),
          ports[String(service.name.dropFirst(3))] == nil else { return }
    pending[service.name] = service
    service.delegate = self
    service.resolve(withTimeout: 5)
  }

  private func finish(_ service: NetService) {
    guard pending[service.name] === service else { return }
    pending.removeValue(forKey: service.name)
    service.delegate = nil
    service.stop()
  }

  func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
    finish(sender)
  }

  func netServiceDidResolveAddress(_ sender: NetService) {
    defer { finish(sender) }
    guard pending[sender.name] === sender, (1024...65535).contains(sender.port) else { return }
    let peer = String(sender.name.dropFirst(3))
    for data in (sender.addresses ?? []).prefix(4) {
      // Only numeric socket addresses from the OS. No host name or TXT redirection.
      var address = sockaddr_storage()
      guard data.count >= MemoryLayout<sockaddr_in>.size, data.count <= MemoryLayout.size(ofValue: address) else { continue }
      _ = withUnsafeMutableBytes(of: &address) { data.copyBytes(to: $0) }
      let family = Int32(address.ss_family)
      guard family == AF_INET || (family == AF_INET6 && data.count >= MemoryLayout<sockaddr_in6>.size) else { continue }
      var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      let result = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
          getnameinfo($0, socklen_t(data.count), &host, socklen_t(NI_MAXHOST), nil, 0, NI_NUMERICHOST)
        }
      }
      guard result == 0 else { continue }
      let path = (family == AF_INET ? "/ip4/" : "/ip6/") + String(cString: host)
      onHint?(path + "/tcp/\(sender.port)/p2p/\(peer)")
    }
  }
}
