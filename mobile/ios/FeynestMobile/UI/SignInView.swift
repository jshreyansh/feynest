import SwiftUI

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var working = false

    var body: some View {
        VStack(spacing: 28) {
            Spacer()
            Image(systemName: "bubble.left.and.text.bubble.right")
                .font(.system(size: 56, weight: .regular))
                .foregroundStyle(.tint)
                .symbolEffect(.pulse, options: .repeating)
            VStack(spacing: 10) {
                Text("Feynest").font(.largeTitle.bold())
                Text("Talk to every manager on your Mac, from your phone or your glasses.")
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Spacer()
            VStack(spacing: 12) {
                Button {
                    working = true
                    Task { await model.signIn(); working = false }
                } label: {
                    Label("Continue with GitHub", systemImage: "person.badge.key")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .prominentButton()
                .controlSize(.large)
                .disabled(working)
                Text("Use the same account you sign in with on your Mac.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(28)
    }
}

struct NotSetUpView: View {
    var body: some View {
        ContentUnavailableView {
            Label("Not set up yet", systemImage: "wrench.and.screwdriver")
        } description: {
            Text("This build has no Feynest server address. Add the Supabase URL and anon key to Config/Secrets.xcconfig and build again.")
        }
    }
}
