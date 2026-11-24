import SwiftUI
import WidgetKit

// Home Screen and Lock Screen widgets: the next flight (and, on the medium size, the one after).
// They read what the app last shared, and refresh it themselves from /api/widget with the session the app shares, so
// gates and delays show up even when the app hasn't been opened.

struct FlightEntry: TimelineEntry {
  let date: Date
  let items: [LiveItem]
}

struct FlightProvider: TimelineProvider {
  func placeholder(in context: Context) -> FlightEntry { FlightEntry(date: .now, items: [.sample]) }

  func getSnapshot(in context: Context, completion: @escaping (FlightEntry) -> Void) {
    let items = WidgetStore.items()
    completion(FlightEntry(date: .now, items: items.isEmpty && context.isPreview ? [.sample] : items))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<FlightEntry>) -> Void) {
    Task {
      var items = WidgetStore.items()
      if let fresh = await fetchItems() { items = fresh; WidgetStore.save(fresh) }
      let now = Date.now
      // Redraw at the moments the words change (boarding, departure, landing), and refresh at least every 15 min
      // when a flight is close, else every hour.
      var moments: [Date] = []
      for i in items.prefix(2) {
        let s = i.state
        moments += [s.depDate.addingTimeInterval(-40 * 60), s.depDate, s.arrDate, s.arrDate.addingTimeInterval(3 * 3600)]
      }
      let entries = ([now] + moments.filter { $0 > now }.sorted().prefix(6)).map { FlightEntry(date: $0, items: items) }
      let soon = items.first.map { $0.state.depDate.timeIntervalSince(now) < 24 * 3600 } ?? false
      completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(soon ? 15 * 60 : 3600))))
    }
  }

  private func fetchItems() async -> [LiveItem]? {
    guard !WidgetStore.auth.isEmpty, let url = URL(string: WidgetStore.api + "/api/widget") else { return nil }
    var req = URLRequest(url: url, timeoutInterval: 12)
    req.setValue(WidgetStore.auth, forHTTPHeaderField: "Authorization")
    struct Res: Decodable { let items: [LiveItem] }
    guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
          let res = try? JSONDecoder().decode(Res.self, from: data) else { return nil }
    return res.items
  }
}

/// The flight that matters at this moment: the first not landed more than an hour ago.
func current(_ items: [LiveItem], at date: Date) -> LiveItem? {
  items.first { $0.state.phase(at: date) != .landed || date < $0.state.arrDate.addingTimeInterval(3600) } ?? items.first
}

struct FlightWidgetView: View {
  @Environment(\.widgetFamily) var family
  let entry: FlightEntry
  var body: some View {
    let item = current(entry.items, at: entry.date)
    switch family {
    case .accessoryInline: InlineView(item: item, now: entry.date)
    case .accessoryRectangular: RectView(item: item, now: entry.date)
    case .accessoryCircular: CircleView(item: item, now: entry.date)
    case .systemMedium: MediumView(items: entry.items, item: item, now: entry.date)
    default: SmallView(item: item, now: entry.date)
    }
  }
}

struct EmptyFlights: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Image(systemName: "airplane").foregroundStyle(FV.coral)
      Text("No flights coming up").font(.subheadline.weight(.semibold))
      Text("Add one in FlightView").font(.caption).foregroundStyle(.secondary)
    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

struct SmallView: View {
  let item: LiveItem?, now: Date
  var body: some View {
    if let i = item {
      let s = i.state
      VStack(alignment: .leading, spacing: 6) {
        HStack { Text(i.number).font(.system(.caption, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral); Spacer() }
        HStack(spacing: 4) {
          Text(i.fromCode).font(.system(size: 22, weight: .bold, design: .rounded))
          Image(systemName: "arrow.right").font(.caption.weight(.bold)).foregroundStyle(FV.coral)
          Text(s.divertedTo.isEmpty ? i.toCode : s.divertedTo).font(.system(size: 22, weight: .bold, design: .rounded))
        }.minimumScaleFactor(0.7).lineLimit(1)
        Text(s.pill(at: now)).font(.caption.weight(.bold)).foregroundStyle(s.tone)
        Spacer(minLength: 0)
        WhenLine(s: s, item: i, now: now).font(.caption.weight(.semibold))
        Text(detailLine(i.attributes, s)).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
      }
      .widgetURL(URL(string: "flightview://flight/\(i.id)"))
    } else { EmptyFlights() }
  }
}

struct MediumView: View {
  let items: [LiveItem], item: LiveItem?, now: Date
  var body: some View {
    if let i = item {
      let s = i.state
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(i.number).font(.system(.subheadline, design: .monospaced).weight(.bold)).foregroundStyle(FV.coral)
          Text(i.airline).font(.caption).foregroundStyle(.secondary).lineLimit(1)
          Spacer()
          Text(s.pill(at: now)).font(.caption.weight(.bold)).foregroundStyle(s.tone)
        }
        HStack(alignment: .firstTextBaseline) {
          AirportColumn(code: i.fromCode, time: FV.time(s.depDate, i.fromTz), align: .leading, big: true)
          Spacer()
          AirportColumn(code: s.divertedTo.isEmpty ? i.toCode : s.divertedTo, time: FV.time(s.arrDate, i.toTz), align: .trailing, big: true)
        }
        HStack {
          WhenLine(s: s, item: i, now: now).font(.caption.weight(.semibold))
          Spacer()
          Text(detailLine(i.attributes, s)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        if let next = items.first(where: { $0.id != i.id && $0.dep > i.dep }) {
          Divider()
          HStack {
            Text("Next").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
            Text("\(next.number)  \(next.fromCode) → \(next.toCode)").font(.system(.caption, design: .monospaced).weight(.semibold))
            Spacer()
            Text(next.state.depDate, style: .date).font(.caption2).foregroundStyle(.secondary)
          }
        }
      }
      .widgetURL(URL(string: "flightview://flight/\(i.id)"))
    } else { EmptyFlights() }
  }
}

/// "Departs in 3 h", "Lands in 47 min", "Landed 12:05".
struct WhenLine: View {
  let s: FlightActivityAttributes.ContentState, item: LiveItem, now: Date
  var body: some View {
    switch s.phase(at: now) {
    case .before, .boarding: Text("Departs ") + Text(s.depDate, style: .relative)
    case .air: Text("Lands in ") + Text(s.arrDate, style: .relative)
    case .landed: Text("Landed \(FV.time(s.arrDate, item.toTz))")
    case .cancelled: Text("Cancelled")
    case .diverted: Text("Diverted")
    }
  }
}

struct InlineView: View {
  let item: LiveItem?, now: Date
  var body: some View {
    if let i = item {
      let s = i.state
      switch s.phase(at: now) {
      case .before, .boarding: Text("\(i.fromCode)→\(i.toCode) ") + Text(s.depDate, style: .relative) + Text(s.gate.isEmpty ? "" : " · \(s.gate)")
      case .air: Text("\(i.number) lands ") + Text(s.arrDate, style: .relative)
      default: Text("\(i.number) \(s.pill(at: now))")
      }
    } else { Text("No flights") }
  }
}

struct RectView: View {
  let item: LiveItem?, now: Date
  var body: some View {
    if let i = item {
      let s = i.state
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 4) { Image(systemName: "airplane"); Text("\(i.fromCode) → \(i.toCode)").font(.headline) }
        Text(s.pill(at: now)).font(.caption.weight(.semibold))
        WhenLine(s: s, item: i, now: now).font(.caption)
      }
      .widgetURL(URL(string: "flightview://flight/\(i.id)"))
    } else { Text("No flights coming up") }
  }
}

struct CircleView: View {
  let item: LiveItem?, now: Date
  var body: some View {
    if let i = item, i.state.phase(at: now) == .air {
      Gauge(value: i.state.progress(at: now)) { Image(systemName: "airplane") } currentValueLabel: { Text(i.toCode).font(.caption2) }
        .gaugeStyle(.accessoryCircularCapacity)
    } else if let i = item {
      VStack(spacing: 0) { Image(systemName: "airplane.departure"); Text(i.state.gate.isEmpty ? i.fromCode : i.state.gate).font(.caption2.weight(.bold)) }
    } else { Image(systemName: "airplane") }
  }
}

struct FlightWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "FlightWidget", provider: FlightProvider()) { entry in
      FlightWidgetView(entry: entry).containerBackground(for: .widget) { Color(.systemBackground) }
    }
    .configurationDisplayName("Next flight")
    .description("Your next flight: countdown, gate, delays, and bags after landing.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline, .accessoryCircular])
  }
}

extension LiveItem {
  static let sample = LiveItem(id: "sample", number: "UA 2337", airline: "United Airlines", fromCode: "SMF", fromCity: "Sacramento",
    toCode: "IAD", toCity: "Dulles", fromTz: "America/Los_Angeles", toTz: "America/New_York", seat: "23A", status: "scheduled",
    dep: Date.now.addingTimeInterval(3 * 3600).timeIntervalSince1970, arr: Date.now.addingTimeInterval(8 * 3600).timeIntervalSince1970,
    schedDep: Date.now.addingTimeInterval(3 * 3600).timeIntervalSince1970, schedArr: Date.now.addingTimeInterval(8 * 3600).timeIntervalSince1970,
    gate: "B12", term: "B", arrGate: "", arrTerm: "", belt: "", aircraft: "Boeing 737-900", tail: "N68801", divertedTo: "",
    wxTemp: "", wxText: "", wxSymbol: "", wxHiLo: "", updated: Date.now.timeIntervalSince1970)
}
