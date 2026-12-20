import SwiftUI

/// One manager's chat. Replies read like ChatGPT and Claude: plain text, your
/// messages in bubbles, asks as cards in the flow. Voice mode lives here too:
/// the composer turns into a voice bar and the chat keeps going above it.
struct ChatView: View {
    let manager: MobileManager
    var startVoice = false

    @Environment(AppModel.self) private var model
    @State private var draft = ""
    @FocusState private var composing: Bool

    private var link: MacLink { model.link }
    private var voice: VoiceSession { model.voice }
    private var chat: ChatState { link.chats[manager.terminalId] ?? ChatState() }
    private var voiceHere: Bool { voice.isOn && voice.terminalId == manager.terminalId }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if chat.messages.isEmpty && chat.streaming.isEmpty && chat.asks.isEmpty {
                    ContentUnavailableView("Say something to \(manager.name)", systemImage: manager.symbol)
                        .padding(.top, 80)
                }
                ForEach(chat.messages) { MessageView(line: $0) }
                if !chat.streaming.isEmpty {
                    MessageView(line: ChatLine(id: "streaming", role: "assistant", text: chat.streaming, at: nil), streaming: true)
                } else if chat.running {
                    ThinkingDots().padding(.leading, 2)
                }
                ForEach(chat.asks) { ask in
                    switch ask {
                    case .approval(let a): ApprovalCard(ask: a, managerName: manager.name)
                    case .question(let q): QuestionCard(ask: q)
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .animation(.smooth, value: chat)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            Group {
                if voiceHere { VoiceBar(managerName: manager.name) } else { composer }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
            .animation(.spring(duration: 0.35), value: voiceHere)
        }
        .navigationTitle(manager.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(manager.name).font(.headline)
                    Text(chat.running ? "Working…" : manager.workdeskName).font(.caption).foregroundStyle(.secondary)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if chat.running {
                        Button("Stop", systemImage: "stop.fill", role: .destructive) { link.stop(manager.terminalId) }
                    }
                    Button(voiceHere ? "End voice" : "Voice", systemImage: "waveform") { toggleVoice() }
                    Button("Refresh", systemImage: "arrow.clockwise") { link.open(manager) }
                } label: {
                    Image(systemName: "ellipsis")
                }
            }
        }
        .task {
            link.open(manager)
            if startVoice && !voiceHere { await voice.begin(with: manager, link: link) }
        }
        .onDisappear { if voiceHere { voice.end() } }
    }

    private var composer: some View {
        GlassGroup(spacing: 10) {
            HStack(alignment: .bottom, spacing: 10) {
                TextField("Message \(manager.name)", text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($composing)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .glassCapsule()

                Button(action: primaryAction) {
                    Image(systemName: primarySymbol)
                        .font(.system(size: 18, weight: .semibold))
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 46, height: 46)
                }
                .buttonStyle(.plain)
                .foregroundStyle(draft.isEmpty && !chat.running ? Color.primary : Color.white)
                .glassCircle(tint: draft.isEmpty && !chat.running ? nil : Color.accentColor)
                .accessibilityLabel(primaryLabel)
                .disabled(!manager.running && draft.isEmpty)
            }
        }
    }

    private var primarySymbol: String {
        if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "arrow.up" }
        return chat.running ? "stop.fill" : "waveform"
    }

    private var primaryLabel: String {
        if !draft.isEmpty { return "Send" }
        return chat.running ? "Stop" : "Talk"
    }

    private func primaryAction() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            link.say(text, to: manager.terminalId, via: .typed)
            draft = ""
        } else if chat.running {
            link.stop(manager.terminalId)
        } else {
            toggleVoice()
        }
    }

    private func toggleVoice() {
        if voiceHere { voice.end(); return }
        composing = false
        if voice.isOn { voice.end() }
        Task { await voice.begin(with: manager, link: link) }
    }
}

struct MessageView: View {
    let line: ChatLine
    var streaming = false

    var body: some View {
        if line.role == "user" {
            HStack {
                Spacer(minLength: 48)
                Text(line.text)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(Color(.secondarySystemFill), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .textSelection(.enabled)
            }
        } else {
            Text(Self.markdown(line.text))
                .font(.body)
                .lineSpacing(3)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .opacity(streaming ? 0.92 : 1)
        }
    }

    static func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

struct ThinkingDots: View {
    var body: some View {
        Image(systemName: "ellipsis")
            .font(.title2)
            .foregroundStyle(.secondary)
            .symbolEffect(.variableColor.iterative, options: .repeating)
            .accessibilityLabel("Working")
    }
}

/// The voice bar that takes the composer's place, as in ChatGPT's voice mode.
struct VoiceBar: View {
    let managerName: String
    @Environment(AppModel.self) private var model

    private var voice: VoiceSession { model.voice }

    var body: some View {
        GlassGroup(spacing: 12) {
            HStack(spacing: 12) {
                Button { voice.end() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "xmark").font(.system(size: 13, weight: .bold))
                        Text("End").font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(Color.red)
                    .padding(.horizontal, 14)
                    .frame(height: 48)
                }
                .buttonStyle(.plain)
                .glassCapsule(tint: Color.red.opacity(0.14))
                .accessibilityLabel("End voice mode")

                VStack(alignment: .leading, spacing: 4) {
                    Text(status).font(.subheadline.weight(.semibold))
                    Text(voice.heard.isEmpty ? hint : voice.heard)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .glassCapsule()

                Button { voice.tap() } label: {
                    Orb(level: voice.level, phase: voice.phase).frame(width: 48, height: 48)
                }
                .buttonStyle(.plain)
                .glassCircle(tint: voice.phase == .confirming ? Color.orange : Color.accentColor)
                .accessibilityLabel(voice.phase == .listening ? "Send" : "Talk")
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: voice.phase)
    }

    private var status: String {
        switch voice.phase {
        case .listening: "Listening"
        case .thinking: "\(managerName) is working"
        case .speaking: "Speaking"
        case .confirming: "Say confirm, or no"
        case .waitingForTap: "Tap to talk"
        case .off: ""
        }
    }

    private var hint: String {
        switch voice.phase {
        case .listening: "Talk, then pause or tap to send"
        case .speaking: "Tap to cut in"
        case .confirming: "Only confirm allows it"
        default: "Replies are read out"
        }
    }
}

private struct Orb: View {
    let level: Float
    let phase: VoiceSession.Phase

    var body: some View {
        ZStack {
            if phase == .listening || phase == .confirming {
                Circle()
                    .fill(.white.opacity(0.35))
                    .scaleEffect(0.55 + CGFloat(level) * 0.5)
                    .animation(.easeOut(duration: 0.12), value: level)
            }
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(.white)
                .symbolEffect(.variableColor.iterative, options: .repeating, isActive: phase == .speaking || phase == .thinking)
                .contentTransition(.symbolEffect(.replace))
        }
    }

    private var symbol: String {
        switch phase {
        case .listening, .confirming: "arrow.up"
        case .speaking: "speaker.wave.2.fill"
        case .thinking: "ellipsis"
        default: "mic.fill"
        }
    }
}
