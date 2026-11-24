import ActivityKit
import SwiftUI
import WidgetKit

// The Live Activity: a boarding pass on the Lock Screen and the flight in the Dynamic Island, then, once the plane is
// at the gate, an "Arrived" card (arrival airport, weather, terminal, gate, baggage belt). Countdowns and the progress
// bar run from the dates themselves, so they stay right between updates.

struct FlightActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: FlightActivityAttributes.self) { context in
      Group {
        if context.state.phase() == .landed { ArrivedLockScreen(a: context.attributes, s: context.state) }
        else { LockScreenPass(a: context.attributes, s: context.state, stale: context.isStale) }
      }
      .activityBackgroundTint(FV.ink)
      .activitySystemActionForegroundColor(FV.cream)
    } dynamicIsland: { context in
      let a = context.attributes, s = context.state, landed = s.phase() == .landed
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          if landed { IslandEnd(code: "✓ \(arrCode(a, s))", time: FV.time(s.arrDate, a.toTz), place: "", align: .leading, tint: FV.green) }
          else { IslandEnd(code: a.fromCode, time: FV.time(s.depDate, a.fromTz), place: FlightActivityAttributes.ContentState.short(s.term, s.gate), align: .leading) }
        }
        DynamicIslandExpandedRegion(.trailing) {
          if landed { IslandWeather(s: s) }
          else { IslandEnd(code: arrCode(a, s), time: FV.time(s.arrDate, a.toTz), place: FlightActivityAttributes.ContentState.short(s.arrTerm, s.arrGate), align: .trailing) }
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 3) {
            Text(a.number).font(.system(.caption, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
            if landed { Pill(text: "Arrived", tone: FV.green) } else { StatusPill(s: s) }
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          // Two short lines, clear of the island's rounded corners (one long line was cut off at the left).
          VStack(alignment: .leading, spacing: 3) {
            if landed {
              Text(FlightActivityAttributes.ContentState.termGate(s.arrTerm, s.arrGate).replacingOccurrences(of: "Term ", with: "Terminal "))
                .font(.footnote.weight(.semibold))
              Text(s.belt.isEmpty ? "Baggage belt not posted yet" : "Bags on belt \(s.belt)")
                .font(.footnote.weight(.bold)).foregroundStyle(s.belt.isEmpty ? Color.secondary : FV.coral)
            } else {
              TripProgress(s: s).padding(.bottom, 4)
              Countdown(s: s).font(.footnote.weight(.semibold)).lineLimit(1)
              Text(islandDetail(a, s)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 8)
        }
      } compactLeading: {
        HStack(spacing: 3) {
          if landed { Image(systemName: "checkmark.circle.fill").foregroundStyle(FV.green) }
          else { Image(systemName: "airplane").foregroundStyle(FV.coral) }
          Text(s.phase() == .air || landed ? arrCode(a, s) : a.fromCode).font(.caption.weight(.bold)).monospaced()
        }
      } compactTrailing: {
        CompactValue(s: s).frame(maxWidth: 64)
      } minimal: {
        Image(systemName: landed ? "checkmark.circle.fill" : s.phase() == .air ? "airplane" : "airplane.departure")
          .foregroundStyle(landed ? FV.green : FV.coral)
      }
      .keylineTint(FV.coral)
    }
  }
}

/// Where the plane is going: the diversion airport, when it has been diverted.
func arrCode(_ a: FlightActivityAttributes, _ s: FlightActivityAttributes.ContentState) -> String { s.divertedTo.isEmpty ? a.toCode : s.divertedTo }

/// The island's second line: seat and boarding time before departure, the aircraft in the air.
func islandDetail(_ a: FlightActivityAttributes, _ s: FlightActivityAttributes.ContentState) -> String {
  switch s.phase() {
  case .air: return [s.planeLine, s.belt.isEmpty ? "" : "Belt \(s.belt)"].filter { !$0.isEmpty }.joined(separator: " · ")
  default: return [a.seat.isEmpty ? "" : "Seat \(a.seat)", "Boarding \(FV.time(s.boardDate, a.fromTz))"].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

/// Gate before departure, belt after landing, else the aircraft (the widgets use this too).
func detailLine(_ a: FlightActivityAttributes, _ s: FlightActivityAttributes.ContentState) -> String {
  switch s.phase() {
  case .landed: return !s.belt.isEmpty ? "Bags: belt \(s.belt)" : (!s.arrGate.isEmpty ? "Arrived at gate \(s.arrGate)" : s.planeLine)
  case .air: return s.planeLine
  default: return [s.gateLine, a.seat.isEmpty ? "" : "Seat \(a.seat)"].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

// MARK: - Lock Screen

struct LockScreenPass: View {
  let a: FlightActivityAttributes
  let s: FlightActivityAttributes.ContentState
  let stale: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(a.number).font(.system(.subheadline, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
        Text(a.airline).font(.subheadline).foregroundStyle(FV.cream.opacity(0.62)).lineLimit(1)
        Spacer(minLength: 4)
        if stale { Label("Updating", systemImage: "arrow.clockwise").font(.caption2).foregroundStyle(FV.cream.opacity(0.6)) }
        else { StatusPill(s: s) }
      }
      HStack(alignment: .top) {
        PassEnd(code: a.fromCode, time: FV.time(s.depDate, a.fromTz), term: s.term, gate: s.gate, belt: "", align: .leading)
        Spacer(minLength: 8)
        PassEnd(code: arrCode(a, s), time: FV.time(s.arrDate, a.toTz), term: s.arrTerm, gate: s.arrGate, belt: s.belt, align: .trailing)
      }
      TripProgress(s: s)
      HStack {
        Countdown(s: s).font(.subheadline.weight(.semibold)).lineLimit(1)
        Spacer(minLength: 8)
        Text(s.phase() == .air ? s.planeLine : (a.seat.isEmpty ? "" : "Seat \(a.seat)"))
          .font(.footnote).foregroundStyle(FV.cream.opacity(0.62)).lineLimit(1)
      }
    }
    .foregroundStyle(FV.cream)
    .padding(16)
  }
}

/// One end of the pass: code, time, and "Term A · Gate B12" (with the belt on the arrival side once posted).
struct PassEnd: View {
  let code: String, time: String, term: String, gate: String, belt: String
  let align: HorizontalAlignment
  var body: some View {
    VStack(alignment: align, spacing: 1) {
      Text(code).font(.system(size: 28, weight: .bold, design: .rounded))
      Text(time).font(.system(.subheadline, design: .monospaced).weight(.semibold)).foregroundStyle(FV.cream.opacity(0.62))
      place.font(.caption).lineLimit(1).minimumScaleFactor(0.8).padding(.top, 2)
    }
  }
  private var place: Text {
    let dim = FV.cream.opacity(0.62)
    var t = Text("Term ").foregroundColor(dim) + Text(term.isEmpty ? "—" : term) + Text(" · Gate ").foregroundColor(dim) + Text(gate.isEmpty ? "—" : gate)
    if !belt.isEmpty { t = t + Text(" · Belt ").foregroundColor(dim) + Text(belt) }
    return t
  }
}

struct ArrivedLockScreen: View {
  let a: FlightActivityAttributes
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 7) {
        Image(systemName: "checkmark.circle.fill").foregroundStyle(FV.green)
        Text("Arrived").font(.subheadline.weight(.bold))
        Text(a.number).font(.system(.footnote, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
        Spacer(minLength: 4)
        Pill(text: s.arrivalWords, tone: s.arrDelayMin >= 15 ? FV.amber : FV.green)
      }
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 2) {
          Text(a.toCity.isEmpty ? arrCode(a, s) : a.toCity).font(.title3.weight(.bold)).lineLimit(1).minimumScaleFactor(0.75)
          Text("\(arrCode(a, s)) · landed \(FV.time(s.arrDate, a.toTz))").font(.footnote).foregroundStyle(FV.cream.opacity(0.62))
        }
        Spacer(minLength: 8)
        if !s.wxTemp.isEmpty {
          VStack(alignment: .trailing, spacing: 2) {
            HStack(spacing: 5) {
              Image(systemName: s.wxSymbol.isEmpty ? "cloud" : s.wxSymbol).symbolRenderingMode(.multicolor)
              Text(s.wxTemp).font(.title2.weight(.semibold))
            }
            Text([s.wxText, s.wxHiLo].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(FV.cream.opacity(0.62)).lineLimit(1)
          }
        }
      }
      HStack(spacing: 8) {
        Tile(label: "Terminal", value: s.arrTerm)
        Tile(label: "Gate", value: s.arrGate)
        Tile(label: "Bags · belt", value: s.belt, hot: true)
      }
    }
    .foregroundStyle(FV.cream)
    .padding(16)
  }
}

struct Tile: View {
  let label: String, value: String
  var hot = false
  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(label.uppercased()).font(.system(size: 10, weight: .semibold)).tracking(0.6).foregroundStyle(FV.cream.opacity(0.62)).lineLimit(1)
      Text(value.isEmpty ? "—" : value).font(.headline.weight(.bold)).foregroundStyle(hot && !value.isEmpty ? FV.coral : FV.cream).lineLimit(1)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10).padding(.vertical, 7)
    .background(FV.cream.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
  }
}

// MARK: - Dynamic Island

struct IslandEnd: View {
  let code: String, time: String, place: String
  let align: HorizontalAlignment
  var tint: Color? = nil
  var body: some View {
    VStack(alignment: align, spacing: 1) {
      Text(code).font(.system(size: 20, weight: .bold, design: .rounded)).foregroundStyle(tint ?? FV.cream).lineLimit(1).minimumScaleFactor(0.8)
      Text(time).font(.system(.caption, design: .monospaced).weight(.semibold)).foregroundStyle(.secondary)
      if !place.isEmpty { Text(place).font(.caption2).lineLimit(1) }
    }
    .padding(align == .leading ? .leading : .trailing, 4)
  }
}

struct IslandWeather: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    VStack(alignment: .trailing, spacing: 1) {
      if s.wxTemp.isEmpty { Text(" ") }
      else {
        HStack(spacing: 4) {
          Image(systemName: s.wxSymbol.isEmpty ? "cloud" : s.wxSymbol).symbolRenderingMode(.multicolor)
          Text(s.wxTemp).font(.system(size: 20, weight: .semibold))
        }
        Text(s.wxText).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      }
    }
    .padding(.trailing, 4)
  }
}

// MARK: - Shared pieces

struct Pill: View {
  let text: String, tone: Color
  var body: some View {
    Text(text).font(.caption2.weight(.bold)).padding(.horizontal, 8).padding(.vertical, 3)
      .background(tone.opacity(0.22), in: Capsule()).foregroundStyle(tone).lineLimit(1)
  }
}

struct StatusPill: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View { Pill(text: s.pill(), tone: s.tone) }
}

/// Kept for the widgets: a code over a time.
struct AirportColumn: View {
  let code: String, time: String
  let align: HorizontalAlignment
  var big = false
  var body: some View {
    VStack(alignment: align, spacing: 0) {
      Text(code).font(.system(size: big ? 30 : 20, weight: .bold, design: .rounded))
      Text(time).font(.system(big ? .callout : .caption, design: .monospaced).weight(.semibold)).foregroundStyle(.secondary)
    }
  }
}

/// The route as a line, filling as the flight goes.
struct TripProgress: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    if s.arr > s.dep, s.phase() == .air {
      ProgressView(timerInterval: s.depDate...s.arrDate, countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
        .progressViewStyle(.linear).tint(FV.coral)
    } else {
      ProgressView(value: s.phase() == .landed ? 1 : 0).progressViewStyle(.linear).tint(FV.coral)
    }
  }
}

/// "Departs in 2:14:05", "Lands in 47:12", or a few words once it no longer counts.
struct Countdown: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    switch s.phase() {
    case .before, .boarding:
      HStack(spacing: 4) { Text(s.phase() == .boarding ? "Boarding · departs in" : "Departs in"); Text(timerInterval: Date.now...s.depDate, countsDown: true).monospacedDigit() }
    case .air:
      HStack(spacing: 4) { Text("Lands in"); Text(timerInterval: Date.now...s.arrDate, countsDown: true).monospacedDigit() }
    case .landed: Text("Landed · \(s.arrivalWords)")
    case .cancelled: Text("Cancelled. Check with the airline.")
    case .diverted: Text(s.divertedTo.isEmpty ? "Diverted" : "Diverted to \(s.divertedTo)")
    }
  }
}

struct CompactValue: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    switch s.phase() {
    case .before: Text(timerInterval: Date.now...s.depDate, countsDown: true).monospacedDigit().font(.caption.weight(.semibold))
    case .boarding: Text(s.gate.isEmpty ? "Board" : s.gate).font(.caption.weight(.bold)).foregroundStyle(FV.coral)
    case .air: Text(timerInterval: Date.now...s.arrDate, countsDown: true).monospacedDigit().font(.caption.weight(.semibold))
    case .landed:
      Text(!s.belt.isEmpty ? "Belt \(s.belt)" : !s.arrGate.isEmpty ? "Gate \(s.arrGate)" : "Landed").font(.caption.weight(.bold)).foregroundStyle(s.belt.isEmpty ? FV.cream : FV.coral)
    case .cancelled: Text("Canc.").font(.caption.weight(.bold)).foregroundStyle(FV.coral)
    case .diverted: Text(s.divertedTo.isEmpty ? "Divert" : s.divertedTo).font(.caption.weight(.bold)).foregroundStyle(FV.coral)
    }
  }
}
