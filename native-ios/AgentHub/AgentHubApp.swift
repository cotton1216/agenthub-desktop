import SwiftUI

@main
struct AgentHubApp: App {
    @StateObject private var hub = HubClient.shared

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(hub)
        }
    }
}
