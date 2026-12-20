import SwiftUI

// Apple's own Liquid Glass on iOS 26, and the closest system material before it.
// Nothing here draws its own chrome: it only picks the system style that fits.

extension View {
    /// A glass panel, for cards that float over the chat.
    @ViewBuilder
    func glassPanel(cornerRadius: CGFloat = 22, tint: Color? = nil) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(tint.map { Glass.regular.tint($0.opacity(0.18)) } ?? .regular, in: .rect(cornerRadius: cornerRadius))
        } else {
            self.background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
    }

    /// A glass capsule that reacts to touch, for the composer and voice bar.
    @ViewBuilder
    func glassCapsule(tint: Color? = nil) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(tint.map { Glass.regular.tint($0).interactive() } ?? .regular.interactive(), in: .capsule)
        } else {
            self.background(tint.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.regularMaterial), in: Capsule())
        }
    }

    /// A round glass control, like the send or mic button.
    @ViewBuilder
    func glassCircle(tint: Color? = nil) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(tint.map { Glass.regular.tint($0).interactive() } ?? .regular.interactive(), in: .circle)
        } else {
            self.background(tint.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.regularMaterial), in: Circle())
        }
    }

    /// The main action: Allow once, Pair, Continue.
    @ViewBuilder
    func prominentButton() -> some View {
        if #available(iOS 26, *) { self.buttonStyle(.glassProminent) } else { self.buttonStyle(.borderedProminent) }
    }

    /// A quieter action beside it: Deny, Skip.
    @ViewBuilder
    func quietButton() -> some View {
        if #available(iOS 26, *) { self.buttonStyle(.glass) } else { self.buttonStyle(.bordered) }
    }
}

/// Groups glass shapes so they blend and morph into each other on iOS 26.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 12
    @ViewBuilder var content: Content

    var body: some View {
        if #available(iOS 26, *) {
            GlassEffectContainer(spacing: spacing) { content }
        } else {
            content
        }
    }
}

extension MobileManager {
    /// The SF Symbol for the agent behind a manager.
    var symbol: String {
        switch agent {
        case "claude": "sparkle"
        case "codex": "chevron.left.forwardslash.chevron.right"
        case "opencode": "curlybraces"
        case "antigravity": "atom"
        case "terminal": "apple.terminal"
        default: "person.crop.circle"
        }
    }

    var tint: Color {
        switch agent {
        case "claude": .orange
        case "codex": .teal
        case "opencode": .indigo
        case "antigravity": .purple
        default: .gray
        }
    }
}

enum When {
    static func short(_ iso: String?) -> String {
        guard let iso, let date = parse(iso) else { return "" }
        if Calendar.current.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        if Calendar.current.isDateInYesterday(date) { return String(localized: "Yesterday") }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }
}
