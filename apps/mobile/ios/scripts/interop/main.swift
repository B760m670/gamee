import Foundation
import Dispatch

enum ChatError: Error { case malformedPublicKey(String) }
// Test-only adapter for the Keychain call. Use an ephemeral test directory.
enum IdentitySession {
  static func persistPrekeys(_ keys: FfiPrekeyStore, slot: Int, identity: FfiIdentity) throws {
    try keys.toBytes().write(to: URL(fileURLWithPath: "test-keys"), options: .atomic)
  }
}
let identity = FfiIdentity.generate()
let node = try FfiP2pNode.spawn(identitySeed: identity.secretBytes(), ledgerDataDir: FileManager.default.currentDirectoryPath + "/swift.redb")
precondition(!node.volunteerStatus().requested)
try node.setVolunteerRelay(enabled: true)
let relayConsent = URL(fileURLWithPath: FileManager.default.currentDirectoryPath + "/swift.redb")
  .deletingPathExtension().appendingPathExtension("volunteer")
precondition(FileManager.default.fileExists(atPath: relayConsent.path))
for _ in 0..<150 {
  if node.volunteerStatus().enabled { break }
  Thread.sleep(forTimeInterval: 0.02)
}
precondition(node.volunteerStatus().enabled)
try node.setVolunteerRelay(enabled: false)
precondition(!FileManager.default.fileExists(atPath: relayConsent.path))
for _ in 0..<150 {
  if !node.volunteerStatus().enabled { break }
  Thread.sleep(forTimeInterval: 0.02)
}
precondition(!node.volunteerStatus().enabled)
let manager = ChatManager(slot: 0, node: node, identity: identity, agreement: FfiAgreementKey.generate(),
  prekeys: FfiPrekeyStore.generate(identity: identity, oneTimeCount: 20))
DeliveryPolicy.allowsDirectDelivery = true
manager.emit = { event in
  if let text = event["plaintext"] as? String, let from = event["peerId"] as? String,
     let encoded = event["peerPublicKeyBase64"] as? String, let key = Data(base64Encoded: encoded) {
    print("Swift received", text)
    _ = try! manager.sendMessage(peerId: from, peerPublicKey: key, plaintext: Data(("Swift:"+text).utf8))
  }
  if let group = event["groupId"] as? String, let text = event["plaintext"] as? String {
    print("Swift group received", text)
    _ = manager.sendGroupMessage(groupId: group, plaintext: Data(("Swift:"+text).utf8))
  }
  if let file = event["localPath"] as? String, let url = URL(string: file) {
    let bytes = try! Data(contentsOf: url)
    precondition(bytes == Data((0..<170000).map { UInt8(truncatingIfNeeded: $0) }))
    print("Swift verified all media bytes")
    try! "ok".write(toFile: "media.ok", atomically: true, encoding: .utf8)
  }
  if event["type"] as? String == "messageSent" { print("Swift ACK") }
  fflush(stdout)
}
Task.detached {
  while let e = await node.nextEvent() {
    if case .listeningOn(let address) = e, address.hasPrefix("/ip4/127.0.0.1/tcp/") {
      let line = identity.publicKeyBytes().base64EncodedString() + " " + address
      try! line.write(toFile: "swift.invite", atomically: true, encoding: .utf8)
    }
    manager.handleP2pEvent(e)
  }
}
Task.detached {
  while !FileManager.default.fileExists(atPath: "android.invite") {
    try await Task.sleep(nanoseconds: 50_000_000)
  }
  let info = try String(contentsOfFile: "android.invite").split(separator: " ")
  let key = Data(base64Encoded: String(info[0]))!
  let peer = try p2pPeerIdFromPublicKey(publicKey: key)
  try node.dial(peerId: peer, knownAddresses: [String(info[1])])
  _ = try manager.sendMessage(peerId: peer, peerPublicKey: key, plaintext: Data("Первое от Swift".utf8))
}
RunLoop.main.run()
