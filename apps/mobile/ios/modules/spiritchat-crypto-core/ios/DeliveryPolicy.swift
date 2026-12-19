import Foundation

/// Encryption protects message contents on either route. An established
/// conversation can use a mix mailbox. With few relays, a single node may
/// still observe both ends. Unknown contacts do not yet poll a shared
/// mailbox, so a first message waits for permission and a live recipient.
enum DeliveryRoute: Equatable {
  case mix
  /// A peer connection, potentially via a Circuit Relay v2 reservation.
  case direct
}

enum DeliveryPolicy {
  private static let allowDirectKey = "spiritchat.allowDirectDelivery"

  /// Whether this device may fall back to a direct connection when no mix
  /// path is available.
  ///
  /// **Off by default, and the default is the point.** A privacy property
  /// that silently degrades under load is not a privacy property — if an
  /// unavailable mix quietly turned into a direct connection, the graph
  /// would leak exactly when the network is at its weakest, and the user
  /// would never know it happened. With this off, a message that cannot be
  /// sent unlinkably stays queued instead, which this project already
  /// treats as an ordinary state rather than an error (there is no server
  /// here; "not deliverable right now" is normal).
  ///
  /// Turning it on is a legitimate choice — a user who values delivery
  /// speed over graph privacy, or who is talking to someone already
  /// publicly associated with them — but it has to be a choice, made once,
  /// knowingly, rather than a behaviour the transport picks on its own.
  static var allowsDirectDelivery: Bool {
    get { UserDefaults.standard.bool(forKey: allowDirectKey) }
    set { UserDefaults.standard.set(newValue, forKey: allowDirectKey) }
  }

  /// The route to use for a message right now.
  ///
  /// `mixPathAvailable` is what the caller currently knows about the mix's
  /// usability. When it is false and direct delivery is not allowed, the
  /// answer is `nil` — meaning "do not send yet", never "send it the fast
  /// way just this once".
  static func route(mixPathAvailable: Bool) -> DeliveryRoute? {
    if mixPathAvailable { return .mix }
    return allowsDirectDelivery ? .direct : nil
  }
}
