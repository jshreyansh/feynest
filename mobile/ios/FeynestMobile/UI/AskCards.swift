import SwiftUI

/// A permission, in the chat. Allow is once only; always-allow stays on the Mac.
/// Anything risky needs Face ID, and the Mac checks the signature itself.
struct ApprovalCard: View {
    let ask: ApprovalAsk
    let managerName: String
    @Environment(AppModel.self) private var model
    @State private var sent = false

    private var needsFaceId: Bool { ask.risk != nil || !ask.allowVia.contains("tap") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("\(managerName) wants to", systemImage: ask.risk == nil ? "hand.raised" : "exclamationmark.shield")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ask.risk == nil ? Color.secondary : Color.orange)

            Text(ask.readBack).font(.body.weight(.medium))

            if let risk = ask.risk {
                Label(risk.label, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }

            if !ask.detail.isEmpty {
                DisclosureGroup("Details") {
                    ScrollView(.horizontal) {
                        Text(ask.detail).font(.footnote.monospaced()).textSelection(.enabled).padding(.vertical, 6)
                    }
                }
                .font(.footnote)
            }

            HStack(spacing: 10) {
                Button("Deny") {
                    sent = true
                    model.link.deny(ask, via: .tap)
                }
                .quietButton()

                Button {
                    sent = true
                    Task { await model.link.allowByTap(ask); sent = false }
                } label: {
                    Label("Allow once", systemImage: needsFaceId ? "faceid" : "checkmark")
                        .frame(maxWidth: .infinity)
                }
                .prominentButton()
                .tint(ask.risk == nil ? Color.accentColor : Color.orange)
            }
            .controlSize(.large)
            .disabled(sent)

            Text("Always-allow is set on your Mac only.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .glassPanel(tint: ask.risk == nil ? nil : Color.orange)
        .sensoryFeedback(.warning, trigger: ask.requestId)
    }
}

/// A question from a manager, answered with taps. A secret one is answered on the Mac.
struct QuestionCard: View {
    let ask: QuestionAsk
    @Environment(AppModel.self) private var model
    @State private var picks: [String: Set<String>] = [:]
    @State private var other: [String: String] = [:]
    @State private var sent = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Question", systemImage: "questionmark.bubble")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)

            if ask.secret {
                Text(ask.questions.first?.question ?? "")
                Label("This asks for something secret, so answer it on your Mac.", systemImage: "lock")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(ask.questions) { q in item(q) }
                HStack(spacing: 10) {
                    Button("Skip") {
                        sent = true
                        model.link.answer(ask, answers: nil, via: .tap)
                    }
                    .quietButton()
                    if needsSubmit {
                        Button {
                            sent = true
                            model.link.answer(ask, answers: answers, via: .tap)
                        } label: {
                            Text("Send").frame(maxWidth: .infinity)
                        }
                        .prominentButton()
                        .disabled(!complete)
                    }
                }
                .controlSize(.large)
                .disabled(sent)
            }
        }
        .padding(16)
        .glassPanel()
    }

    @ViewBuilder
    private func item(_ q: QuestionItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !q.header.isEmpty { Text(q.header).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase) }
            Text(q.question).font(.body.weight(.medium))
            ForEach(q.options ?? [], id: \.label) { option in
                Button {
                    choose(option.label, in: q)
                } label: {
                    HStack(alignment: .firstTextBaseline) {
                        Image(systemName: picked(option.label, in: q) ? (q.multiSelect ? "checkmark.square.fill" : "largecircle.fill.circle") : (q.multiSelect ? "square" : "circle"))
                            .foregroundStyle(.tint)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(option.label).foregroundStyle(.primary)
                                if option.recommended == true {
                                    Text("Suggested").font(.caption2.weight(.semibold)).foregroundStyle(.tint)
                                }
                            }
                            if let d = option.description { Text(d).font(.footnote).foregroundStyle(.secondary) }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(sent)
            }
            if q.allowOther || (q.options ?? []).isEmpty {
                TextField("Your answer", text: Binding(get: { other[q.id] ?? "" }, set: { other[q.id] = $0 }), axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .disabled(sent)
            }
        }
    }

    /// One plain single-choice question sends on tap, as in a chat app.
    private var needsSubmit: Bool {
        !(ask.questions.count == 1 && !(ask.questions[0].multiSelect) && !(ask.questions[0].options ?? []).isEmpty && !ask.questions[0].allowOther)
    }

    private func picked(_ label: String, in q: QuestionItem) -> Bool { picks[q.id]?.contains(label) ?? false }

    private func choose(_ label: String, in q: QuestionItem) {
        if q.multiSelect {
            var set = picks[q.id] ?? []
            if set.contains(label) { set.remove(label) } else { set.insert(label) }
            picks[q.id] = set
        } else {
            picks[q.id] = [label]
            other[q.id] = nil
            if !needsSubmit {
                sent = true
                model.link.answer(ask, answers: [q.id: [label]], via: .tap)
            }
        }
    }

    private var answers: [String: [String]] {
        var out: [String: [String]] = [:]
        for q in ask.questions {
            var list = Array(picks[q.id] ?? [])
            if let typed = other[q.id]?.trimmingCharacters(in: .whitespacesAndNewlines), !typed.isEmpty { list = q.multiSelect ? list + [typed] : [typed] }
            out[q.id] = list
        }
        return out
    }

    private var complete: Bool { ask.questions.allSatisfy { !(answers[$0.id] ?? []).isEmpty } }
}
