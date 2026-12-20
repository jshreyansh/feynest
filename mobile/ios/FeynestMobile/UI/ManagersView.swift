import SwiftUI

enum Route: Hashable {
    case chat(terminalId: String, voice: Bool)
}

/// Every manager on every workdesk, like a messages list. No floating button:
/// voice starts from each chat, from a swipe, or from the glasses.
struct ManagersView: View {
    @Environment(AppModel.self) private var model
    @State private var path: [Route] = []
    @State private var query = ""
    @State private var showSettings = false

    private var link: MacLink { model.link }

    private var filtered: [MobileManager] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let list = link.managers.sorted { ($0.openAsks > 0 ? 0 : 1, $1.lastAt ?? "") < ($1.openAsks > 0 ? 0 : 1, $0.lastAt ?? "") }
        guard !q.isEmpty else { return list }
        return list.filter { $0.name.lowercased().contains(q) || $0.workdeskName.lowercased().contains(q) || ($0.lastReply ?? "").lowercased().contains(q) }
    }

    private struct Desk: Identifiable { var name: String; var managers: [MobileManager]; var id: String { name } }

    private var workdesks: [Desk] {
        var order: [String] = []
        var groups: [String: [MobileManager]] = [:]
        for m in filtered where m.openAsks == 0 {
            if groups[m.workdeskName] == nil { order.append(m.workdeskName) }
            groups[m.workdeskName, default: []].append(m)
        }
        return order.map { Desk(name: $0, managers: groups[$0] ?? []) }
    }

    private var needsYou: [MobileManager] { filtered.filter { $0.openAsks > 0 } }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !needsYou.isEmpty {
                    Section("Needs you") {
                        ForEach(needsYou) { row($0) }
                    }
                }
                ForEach(workdesks) { desk in
                    Section(desk.name) {
                        ForEach(desk.managers) { row($0) }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .overlay { emptyState }
            .navigationTitle("Managers")
            .toolbarTitleDisplayMode(.large)
            .searchable(text: $query, prompt: "Search managers")
            .refreshable { await link.refresh() }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { ConnectionDot(connection: link.connection, macName: link.paired?.macName, macOnline: link.macOnline) }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { showSettings = true }
                }
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .chat(let id, let voice):
                    if let manager = link.managers.first(where: { $0.terminalId == id }) {
                        ChatView(manager: manager, startVoice: voice)
                    } else {
                        ContentUnavailableView("That manager is gone", systemImage: "person.crop.circle.badge.questionmark")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ manager: MobileManager) -> some View {
        NavigationLink(value: Route.chat(terminalId: manager.terminalId, voice: false)) {
            ManagerRow(manager: manager, typing: link.chats[manager.terminalId]?.running ?? manager.busy)
        }
        .disabled(!manager.chat)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if manager.chat && manager.running {
                Button("Talk", systemImage: "waveform") { path.append(.chat(terminalId: manager.terminalId, voice: true)) }
                    .tint(.accentColor)
            }
        }
        .swipeActions(edge: .trailing) {
            if manager.busy {
                Button("Stop", systemImage: "stop.fill", role: .destructive) { link.stop(manager.terminalId) }
            }
        }
        .contextMenu {
            if manager.chat {
                Button("Open chat", systemImage: "bubble.left") { path.append(.chat(terminalId: manager.terminalId, voice: false)) }
                if manager.running {
                    Button("Talk", systemImage: "waveform") { path.append(.chat(terminalId: manager.terminalId, voice: true)) }
                }
            }
            if manager.busy {
                Button("Stop", systemImage: "stop.fill", role: .destructive) { link.stop(manager.terminalId) }
            }
        } preview: {
            ManagerPreview(manager: manager)
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if link.managers.isEmpty {
            switch link.connection {
            case .live where !link.macOnline:
                ContentUnavailableView("\(link.paired?.macName ?? "Your Mac") is away", systemImage: "laptopcomputer.slash",
                                       description: Text("Open Feynest on your Mac. Anything you send now waits until it's back."))
            case .live:
                ContentUnavailableView("No managers yet", systemImage: "person.2", description: Text("Managers you open on your Mac show up here."))
            case .connecting:
                ProgressView("Reaching \(link.paired?.macName ?? "your Mac")…")
            case .failed(let why):
                ContentUnavailableView {
                    Label("Can't reach your Mac", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(why)
                } actions: {
                    Button("Try again") { Task { await link.refresh() } }.prominentButton()
                }
            case .idle:
                ProgressView()
            }
        } else if filtered.isEmpty {
            ContentUnavailableView.search(text: query)
        }
    }
}

struct ManagerRow: View {
    let manager: MobileManager
    let typing: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: manager.symbol)
                .font(.title3)
                .foregroundStyle(manager.tint)
                .frame(width: 44, height: 44)
                .background(manager.tint.opacity(0.14), in: Circle())
                .overlay(alignment: .bottomTrailing) {
                    if manager.running {
                        Circle().fill(.green).frame(width: 11, height: 11)
                            .overlay(Circle().stroke(Color(.systemBackground), lineWidth: 2))
                    }
                }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(manager.name).font(.headline).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(When.short(manager.lastAt)).font(.caption).foregroundStyle(.secondary)
                }
                HStack(alignment: .top) {
                    Group {
                        if manager.openAsks > 0 {
                            Text(manager.openAsks == 1 ? "Waiting on your answer" : "\(manager.openAsks) things waiting on you")
                                .foregroundStyle(.orange)
                        } else if typing {
                            Text("Working…").foregroundStyle(.tint)
                        } else if !manager.chat {
                            Text("Runs in a terminal. Open it on your Mac.").foregroundStyle(.secondary)
                        } else {
                            Text(manager.lastReply ?? "No messages yet").foregroundStyle(.secondary)
                        }
                    }
                    .font(.subheadline)
                    .lineLimit(2)
                    Spacer(minLength: 8)
                    if manager.openAsks > 0 {
                        Text("\(manager.openAsks)")
                            .font(.caption.bold())
                            .foregroundStyle(.white)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(.orange, in: Capsule())
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

private struct ManagerPreview: View {
    let manager: MobileManager

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(manager.name, systemImage: manager.symbol).font(.headline)
            Text(manager.workdeskName).font(.subheadline).foregroundStyle(.secondary)
            if let reply = manager.lastReply { Text(reply).font(.body).lineLimit(8) }
        }
        .padding()
        .frame(width: 300, alignment: .leading)
    }
}

struct ConnectionDot: View {
    let connection: MacLink.Connection
    let macName: String?
    var macOnline = true

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(macName ?? "Mac").font(.subheadline).lineLimit(1)
        }
        .accessibilityLabel(label)
    }

    private var color: Color {
        switch connection {
        case .live: macOnline ? .green : .orange
        case .connecting: .yellow
        case .failed: .red
        case .idle: .gray
        }
    }

    private var label: String {
        switch connection {
        case .live: macOnline ? "Connected to \(macName ?? "your Mac")" : "\(macName ?? "Your Mac") is away"
        case .connecting: "Connecting"
        case .failed: "Not connected"
        case .idle: "Not connected"
        }
    }
}
