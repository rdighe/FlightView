import ActivityKit
import Foundation
import SwiftUI

// Shared by the app (which starts, updates and ends Live Activities) and the widget extension (which draws them, and
// the Home Screen / Lock Screen widgets). The JSON shape comes from server/live.js: times are Unix seconds, strings are
// never null. Keep ContentState field for field with liveState() there: the server's Live Activity pushes decode into it.

let appGroup = "group.com.rohanatstanford.flightview"

struct FlightActivityAttributes: ActivityAttributes {
  // Fixed for the activity: who and where.
  var id: String
  var number: String
  var airline: String
  var fromCode: String
  var fromCity: String
  var toCode: String
  var toCity: String
  var fromTz: String
  var toTz: String
  var seat: String

  // Everything that moves.
  struct ContentState: Codable, Hashable {
    var status: String      // scheduled | delayed | departed | landed | cancelled | diverted
    var dep: Double         // best departure time (actual, estimated, scheduled)
    var arr: Double         // best arrival time
    var schedDep: Double
    var schedArr: Double
    var gate: String
    var term: String
    var arrGate: String
    var arrTerm: String
    var belt: String
    var aircraft: String
    var tail: String
    var divertedTo: String
    var wxTemp: String      // arrival airport weather, once landed: "54°", "Cloudy", an SF Symbol name, "H 58° L 41°"
    var wxText: String
    var wxSymbol: String
    var wxHiLo: String
    var updated: Double
  }
}

/// One flight for the widgets: the attributes and the state together (liveItem() in server/live.js).
struct LiveItem: Codable, Hashable, Identifiable {
  var id: String
  var number: String
  var airline: String
  var fromCode: String
  var fromCity: String
  var toCode: String
  var toCity: String
  var fromTz: String
  var toTz: String
  var seat: String
  var status: String
  var dep: Double
  var arr: Double
  var schedDep: Double
  var schedArr: Double
  var gate: String
  var term: String
  var arrGate: String
  var arrTerm: String
  var belt: String
  var aircraft: String
  var tail: String
  var divertedTo: String
  var wxTemp: String
  var wxText: String
  var wxSymbol: String
  var wxHiLo: String
  var updated: Double

  var state: FlightActivityAttributes.ContentState {
    .init(status: status, dep: dep, arr: arr, schedDep: schedDep, schedArr: schedArr, gate: gate, term: term, arrGate: arrGate,
          arrTerm: arrTerm, belt: belt, aircraft: aircraft, tail: tail, divertedTo: divertedTo,
          wxTemp: wxTemp, wxText: wxText, wxSymbol: wxSymbol, wxHiLo: wxHiLo, updated: updated)
  }
  var attributes: FlightActivityAttributes {
    .init(id: id, number: number, airline: airline, fromCode: fromCode, fromCity: fromCity, toCode: toCode, toCity: toCity, fromTz: fromTz, toTz: toTz, seat: seat)
  }
}

/// What the app shares with the widgets through the App Group: the flights, and how to refresh them.
struct WidgetStore {
  static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }
  static func items() -> [LiveItem] {
    guard let data = defaults?.data(forKey: "items") else { return [] }
    return (try? JSONDecoder().decode([LiveItem].self, from: data)) ?? []
  }
  static func save(_ items: [LiveItem]) {
    if let data = try? JSONEncoder().encode(items) { defaults?.set(data, forKey: "items") }
  }
  static var api: String { defaults?.string(forKey: "api") ?? "https://flightview.rohandighe1.workers.dev" }
  static var auth: String { defaults?.string(forKey: "auth") ?? "" }
}

// MARK: - Display helpers shared by the Live Activity and the widgets

enum Phase { case before, boarding, air, landed, cancelled, diverted }

extension FlightActivityAttributes.ContentState {
  var depDate: Date { Date(timeIntervalSince1970: dep) }
  var arrDate: Date { Date(timeIntervalSince1970: arr) }
  var delayMin: Int { schedDep > 0 && dep > 0 ? Int(((dep - schedDep) / 60).rounded()) : 0 }
  var arrDelayMin: Int { schedArr > 0 && arr > 0 ? Int(((arr - schedArr) / 60).rounded()) : 0 }
  func phase(at now: Date = .now) -> Phase {
    switch status {
    case "cancelled": return .cancelled
    case "diverted": return .diverted
    case "landed": return .landed
    case "departed": return now >= arrDate ? .landed : .air
    default:
      if now >= arrDate { return .landed }
      if now >= depDate { return .air }
      if now >= depDate.addingTimeInterval(-40 * 60) { return .boarding }
      return .before
    }
  }
  /// Short words for the status pill.
  func pill(at now: Date = .now) -> String {
    switch phase(at: now) {
    case .cancelled: return "Cancelled"
    case .diverted: return divertedTo.isEmpty ? "Diverted" : "Diverted to \(divertedTo)"
    case .landed: return arrDelayMin >= 15 ? "Landed \(fmtDur(arrDelayMin)) late" : "Landed"
    case .air: return "In the air"
    case .boarding: return delayMin >= 15 ? "Boarding · late" : "Boarding"
    case .before: return delayMin >= 15 ? "Delayed \(fmtDur(delayMin))" : "On time"
    }
  }
  var tone: Color {
    switch status {
    case "cancelled", "diverted": return FV.coral
    default: return delayMin >= 15 || arrDelayMin >= 15 ? FV.amber : FV.green
    }
  }
  /// Fraction of the trip flown, by the clock.
  func progress(at now: Date = .now) -> Double {
    guard arr > dep else { return 0 }
    return min(1, max(0, (now.timeIntervalSince1970 - dep) / (arr - dep)))
  }
  var gateLine: String {
    var bits: [String] = []
    if !term.isEmpty { bits.append("Terminal \(term)") }
    if !gate.isEmpty { bits.append("Gate \(gate)") }
    return bits.joined(separator: " · ")
  }
  var planeLine: String { [aircraft, tail].filter { !$0.isEmpty }.joined(separator: " · ") }
  /// "Term A · Gate B12" ("—" for what isn't known yet), for either end.
  static func termGate(_ term: String, _ gate: String) -> String { "Term \(term.isEmpty ? "—" : term) · Gate \(gate.isEmpty ? "—" : gate)" }
  var depTermGate: String { Self.termGate(term, gate) }
  var arrTermGate: String { Self.termGate(arrTerm, arrGate) }
  /// "A · B12": the short form for the Dynamic Island.
  static func short(_ term: String, _ gate: String) -> String { [term, gate].filter { !$0.isEmpty }.joined(separator: " · ") }
  var boardDate: Date { depDate.addingTimeInterval(-40 * 60) }
  /// Early, on time or late at landing, in words.
  var arrivalWords: String { arrDelayMin <= -5 ? "\(fmtDur(arrDelayMin)) early" : arrDelayMin >= 15 ? "\(fmtDur(arrDelayMin)) late" : "On time" }
}

func fmtDur(_ min: Int) -> String {
  let m = abs(min)
  return m >= 60 ? (m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min") : "\(m) min"
}

enum FV {
  static let coral = Color(red: 0.851, green: 0.278, blue: 0.184)       // #D9472F
  static let ink = Color(red: 0.106, green: 0.102, blue: 0.090)         // #1B1A17
  static let cream = Color(red: 0.965, green: 0.945, blue: 0.906)       // #F6F1E7
  static let green = Color(red: 0.49, green: 0.83, blue: 0.63)          // #7DD3A0
  static let amber = Color(red: 0.95, green: 0.73, blue: 0.35)          // #F2B95A
  /// A time at an airport, in its own time zone (as on a boarding pass).
  static func time(_ d: Date, _ tz: String) -> String {
    let f = DateFormatter(); f.dateStyle = .none; f.timeStyle = .short
    if let z = TimeZone(identifier: tz) { f.timeZone = z }
    return f.string(from: d)
  }
}
