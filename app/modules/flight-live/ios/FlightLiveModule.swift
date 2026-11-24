import ActivityKit
import ExpoModulesCore
import WidgetKit

// The app's side of the widgets and Live Activities, called from App.js with what the web app sends ({type: 'live'}).
//   setWidgetData(itemsJson, api, auth)  share the flights and the session with the widgets, and redraw them
//   sync(itemsJson)                      start, update or end one Live Activity per flight (item.want says which)
//   endAll()                             on sign-out
// Events: onActivityToken {flightId, token} (each activity's push token; they rotate), onStartToken {token} (push to start).

public class FlightLiveModule: Module {
  private var watched = Set<String>()
  private var startTokenTask: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("FlightLive")
    Events("onActivityToken", "onStartToken")

    Function("setWidgetData") { (json: String, api: String, auth: String) in
      let d = WidgetStore.defaults
      if let items = Self.decode(json) { WidgetStore.save(items) }
      d?.set(api, forKey: "api")
      d?.set(auth, forKey: "auth")
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("clear") {
      let d = WidgetStore.defaults
      ["items", "api", "auth"].forEach { d?.removeObject(forKey: $0) }
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("areActivitiesEnabled") { () -> Bool in
      if #available(iOS 16.2, *) { return ActivityAuthorizationInfo().areActivitiesEnabled }
      return false
    }

    AsyncFunction("sync") { (json: String) in
      guard #available(iOS 16.2, *), let items = Self.decode(json) else { return }
      await self.sync(items)
    }

    AsyncFunction("endAll") {
      guard #available(iOS 16.2, *) else { return }
      for a in Activity<FlightActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
    }

    OnStartObserving {
      guard #available(iOS 17.2, *) else { return }
      self.startTokenTask?.cancel()
      self.startTokenTask = Task {
        for await data in Activity<FlightActivityAttributes>.pushToStartTokenUpdates {
          self.sendEvent("onStartToken", ["token": Self.hex(data)])
        }
      }
      // Activities started earlier (or by a push) still need their tokens forwarded.
      for a in Activity<FlightActivityAttributes>.activities { self.watch(a) }
    }
  }

  static func decode(_ json: String) -> [LiveItem]? {
    struct Wanted: Decodable { let want: Bool? }
    guard let data = json.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode([LiveItem].self, from: data)
  }
  static func wants(_ json: String) -> [String: Bool] {
    guard let data = json.data(using: .utf8), let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [:] }
    return Dictionary(arr.compactMap { o in (o["id"] as? String).map { ($0, (o["want"] as? Bool) ?? false) } }, uniquingKeysWith: { a, _ in a })
  }
  static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

  @available(iOS 16.2, *)
  private func sync(_ items: [LiveItem]) async {
    let want = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    let wanted = Set(items.filter { Self.inWindow($0) }.map(\.id))
    // Update or end the ones running.
    for a in Activity<FlightActivityAttributes>.activities {
      let id = a.attributes.id
      if let item = want[id], wanted.contains(id) {
        if a.content.state != item.state { await a.update(ActivityContent(state: item.state, staleDate: Self.stale(item), relevanceScore: 80)) }
        watch(a)
      } else if let item = want[id] {
        await a.end(ActivityContent(state: item.state, staleDate: nil), dismissalPolicy: .default)
      } else if !items.isEmpty {
        await a.end(nil, dismissalPolicy: .default)  // the flight was deleted
      }
    }
    // Start the missing ones (one at a time is plenty: the next flight).
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let running = Set(Activity<FlightActivityAttributes>.activities.map { $0.attributes.id })
    for item in items where wanted.contains(item.id) && !running.contains(item.id) {
      do {
        let a = try Activity.request(attributes: item.attributes,
                                     content: ActivityContent(state: item.state, staleDate: Self.stale(item), relevanceScore: 80),
                                     pushType: .token)
        watch(a)
      } catch { print("FlightLive: could not start \(item.id): \(error)") }
      break
    }
  }

  /// Within 6 h of departure until 1 h after landing (server/live.js wantsActivity), by the item's own times.
  static func inWindow(_ i: LiveItem, now: Date = .now) -> Bool {
    let s = i.state
    if s.status == "cancelled" { return now < s.depDate }
    return now >= s.depDate.addingTimeInterval(-6 * 3600) && now <= s.arrDate.addingTimeInterval(3600)
  }

  /// Show "Updating" if nothing new has come for a while once the flight is close.
  static func stale(_ i: LiveItem) -> Date { Date.now.addingTimeInterval(i.state.phase() == .before ? 3 * 3600 : 45 * 60) }

  @available(iOS 16.2, *)
  private func watch(_ a: Activity<FlightActivityAttributes>) {
    guard !watched.contains(a.id) else { return }
    watched.insert(a.id)
    let flightId = a.attributes.id
    Task {
      for await data in a.pushTokenUpdates { self.sendEvent("onActivityToken", ["flightId": flightId, "token": Self.hex(data)]) }
    }
  }
}
