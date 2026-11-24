import ActivityKit
import SwiftUI
import WidgetKit

// The Live Activity: a boarding pass on the Lock Screen, and the flight in the Dynamic Island.
// Countdowns and the progress bar run from the dates themselves, so they stay right between updates.

struct FlightActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: FlightActivityAttributes.self) { context in
      LockScreenPass(a: context.attributes, s: context.state, stale: context.isStale)
        .activityBackgroundTint(FV.ink)
        .activitySystemActionForegroundColor(FV.cream)
    } dynamicIsland: { context in
      let a = context.attributes, s = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          AirportColumn(code: a.fromCode, time: FV.time(s.depDate, a.fromTz), align: .leading)
        }
        DynamicIslandExpandedRegion(.trailing) {
          AirportColumn(code: a.toCode, time: FV.time(s.arrDate, a.toTz), align: .trailing)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 2) {
            Text(a.number).font(.system(.caption, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
            StatusPill(s: s)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 6) {
            TripProgress(s: s)
            HStack {
              Countdown(s: s).font(.footnote.weight(.semibold))
              Spacer()
              Text(detailLine(a, s)).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
          }
        }
      } compactLeading: {
        HStack(spacing: 3) {
          Image(systemName: "airplane").foregroundStyle(FV.coral)
          Text(s.phase() == .air || s.phase() == .landed ? a.toCode : a.fromCode).font(.caption.weight(.bold)).monospaced()
        }
      } compactTrailing: {
        CompactValue(s: s).frame(maxWidth: 64)
      } minimal: {
        Image(systemName: s.phase() == .air ? "airplane" : "airplane.departure").foregroundStyle(FV.coral)
      }
      .keylineTint(FV.coral)
    }
  }
}

/// Gate before departure, belt after landing, else the aircraft.
func detailLine(_ a: FlightActivityAttributes, _ s: FlightActivityAttributes.ContentState) -> String {
  switch s.phase() {
  case .landed: return !s.belt.isEmpty ? "Bags: belt \(s.belt)" : (!s.arrGate.isEmpty ? "Arrived at gate \(s.arrGate)" : s.planeLine)
  case .air: return s.planeLine
  default: return [s.gateLine, a.seat.isEmpty ? "" : "Seat \(a.seat)"].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

struct LockScreenPass: View {
  let a: FlightActivityAttributes
  let s: FlightActivityAttributes.ContentState
  let stale: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(a.number).font(.system(.subheadline, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
        Text(a.airline).font(.subheadline).foregroundStyle(FV.cream.opacity(0.7)).lineLimit(1)
        Spacer()
        if stale { Label("Updating", systemImage: "arrow.clockwise").font(.caption2).foregroundStyle(FV.cream.opacity(0.6)) }
        else { StatusPill(s: s) }
      }
      HStack(alignment: .firstTextBaseline) {
        AirportColumn(code: a.fromCode, time: FV.time(s.depDate, a.fromTz), align: .leading, big: true)
        Spacer()
        AirportColumn(code: s.divertedTo.isEmpty ? a.toCode : s.divertedTo, time: FV.time(s.arrDate, a.toTz), align: .trailing, big: true)
      }
      TripProgress(s: s)
      HStack {
        Countdown(s: s).font(.subheadline.weight(.semibold))
        Spacer()
        Text(detailLine(a, s)).font(.footnote).foregroundStyle(FV.cream.opacity(0.75)).lineLimit(1)
      }
    }
    .foregroundStyle(FV.cream)
    .padding(16)
  }
}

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

struct StatusPill: View {
  let s: FlightActivityAttributes.ContentState
  var body: some View {
    Text(s.pill())
      .font(.caption2.weight(.bold))
      .padding(.horizontal, 8).padding(.vertical, 3)
      .background(s.tone.opacity(0.22), in: Capsule())
      .foregroundStyle(s.tone)
      .lineLimit(1)
  }
}

/// The route as a line with the plane on it.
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
    case .landed: Text(s.arrDelayMin <= -5 ? "Landed \(fmtDur(s.arrDelayMin)) early" : s.arrDelayMin >= 15 ? "Landed \(fmtDur(s.arrDelayMin)) late" : "Landed on time")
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
    case .landed: Text(s.belt.isEmpty ? "Landed" : "Belt \(s.belt)").font(.caption.weight(.bold))
    case .cancelled: Text("Canc.").font(.caption.weight(.bold)).foregroundStyle(FV.coral)
    case .diverted: Text(s.divertedTo.isEmpty ? "Divert" : s.divertedTo).font(.caption.weight(.bold)).foregroundStyle(FV.coral)
    }
  }
}
