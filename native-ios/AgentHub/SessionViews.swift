import SwiftUI

struct SessionsView: View {
    @EnvironmentObject var hub: HubClient
    @State private var sessions: [SessionItem] = []
    @State private var filterType = ""
    @State private var unreadOnly = false
    @State private var search = ""
    @State private var unreadCount = 0
    @State private var loading = false

    private let timer = Timer.publish(every: 4, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        filterPill(label: "全部", active: filterType.isEmpty && !unreadOnly) { filterType = ""; unreadOnly = false; load() }
                        filterPill(label: "Codex", active: filterType == "codex") { filterType = "codex"; load() }
                        filterPill(label: "豆包", active: filterType == "doubao") { filterType = "doubao"; load() }
                        filterPill(label: "WorkBuddy", active: filterType == "workbuddy") { filterType = "workbuddy"; load() }
                        filterPill(label: "只看未读", active: unreadOnly) { unreadOnly.toggle(); load() }
                    }.padding(.horizontal, 12).padding(.vertical, 8)
                }
                Text("共 \(sessions.count) 个会话 · 未读消息 \(unreadCount)")
                    .font(.caption).foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.bottom, 4)

                List(sessions) { item in
                    NavigationLink(destination: SessionDetailView(sessionId: item.id, initialTitle: item.title, initialType: item.agentType)) {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 6) {
                                Text(MarkdownParser.agentLabel(item.agentType)).font(.system(size: 11, weight: .bold))
                                    .foregroundColor(typeColor(item.agentType))
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(typeColor(item.agentType).opacity(0.13)).clipShape(Capsule())
                                Text(item.title).font(.system(size: 14.5, weight: item.unread > 0 ? .bold : .regular))
                                    .lineLimit(1)
                                if item.pinned { Text("📌").font(.caption2) }
                                Spacer()
                                if item.unread > 0 {
                                    Text(item.unread > 99 ? "99+" : "\(item.unread)")
                                        .font(.system(size: 11, weight: .bold)).foregroundColor(.white)
                                        .padding(.horizontal, 6).padding(.vertical, 1).background(Color.red).clipShape(Capsule())
                                }
                            }
                            if !item.snippet.isEmpty {
                                Text(item.snippet).font(.system(size: 12)).foregroundColor(.secondary).lineLimit(1)
                            }
                            Text("\(item.messageCount) 条消息 · \(formatTime(item.updatedAt))").font(.system(size: 11)).foregroundColor(.secondary)
                        }.padding(.vertical, 4)
                    }
                }
                .listStyle(.plain)
                .refreshable { await refreshAsync() }
            }
            .navigationTitle("Agent 会话")
            .searchable(text: $search, prompt: "搜索会话标题、目录")
            .onChange(of: search) { _ in load() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("立即同步") { syncNow() }
                }
            }
            .onAppear { load() }
            .onReceive(timer) { _ in loadQuiet() }
            .onChange(of: hub.revision) { _ in loadQuiet() }
        }
    }

    private func filterPill(label: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label).font(.system(size: 12.5, weight: active ? .bold : .regular))
                .foregroundColor(active ? .white : .primary)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(active ? Color.blue : Color(.secondarySystemGroupedBackground)).cornerRadius(14)
        }
        .buttonStyle(.plain)
    }

    private func load() {
        guard hub.state == .online else { return }
        loading = true
        var params: [String: Any] = [:]
        if !search.isEmpty { params["query"] = search }
        if !filterType.isEmpty { params["agentType"] = filterType }
        if unreadOnly { params["unreadOnly"] = true }
        hub.rpcDecode(SessionListResponse.self, "mwAgentSessions", params: params) { res in
            DispatchQueue.main.async {
                loading = false
                if let r = try? res.get() {
                    self.sessions = r.sessions
                    self.unreadCount = r.unreadSummary?.unreadMessages ?? 0
                }
            }
        }
    }

    private func loadQuiet() { load() }

    private func refreshAsync() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            var params: [String: Any] = [:]
            if !search.isEmpty { params["query"] = search }
            hub.rpcDecode(SessionListResponse.self, "mwAgentSessions", params: params) { res in
                DispatchQueue.main.async {
                    if let r = try? res.get() { self.sessions = r.sessions }
                    cont.resume()
                }
            }
        }
    }

    private func syncNow() {
        hub.rpc("mwAgentSessionsToggle", params: ["enabled": true]) { _ in
            self.hub.rpc("mwAgentSessionsSync", params: [:], timeout: 120) { _ in
                DispatchQueue.main.async { self.load() }
            }
        }
    }

    private func typeColor(_ t: String) -> Color {
        switch t.lowercased() {
        case "codex": return .blue
        case "doubao": return .green
        case "workbuddy": return .orange
        default: return .purple
        }
    }

    private func formatTime(_ ts: Double) -> String {
        guard ts > 0 else { return "" }
        let fmt = DateFormatter(); fmt.dateFormat = "MM-dd HH:mm"
        return fmt.string(from: Date(timeIntervalSince1970: ts / 1000.0))
    }
}

struct SessionDetailView: View {
    let sessionId: String
    let initialTitle: String
    let initialType: String

    @EnvironmentObject var hub: HubClient
    @Environment(\.dismiss) var dismiss

    @State private var title: String = ""
    @State private var agentType: String = ""
    @State private var messages: [MessageItem] = []
    @State private var pinned = false
    @State private var draft = ""
    @State private var sending = false
    @State private var openedTriggered = false
    @State private var stateText = ""

    private let timer = Timer.publish(every: 1.5, on: .main, in: .common).autoconnect()

    init(sessionId: String, initialTitle: String, initialType: String) {
        self.sessionId = sessionId
        self.initialTitle = initialTitle
        self.initialType = initialType
        _title = State(initialValue: initialTitle)
        _agentType = State(initialValue: initialType)
    }

    var body: some View {
        VStack(spacing: 0) {
            // 顶部单行：类型胶囊在前 + 标题一行小字 + 置顶（无消息数）
            HStack(spacing: 8) {
                Button { dismiss() } label: { Image(systemName: "chevron.left").font(.headline) }.foregroundColor(.primary)
                Text(MarkdownParser.agentLabel(agentType)).font(.system(size: 11, weight: .bold))
                    .foregroundColor(.blue).padding(.horizontal, 7).padding(.vertical, 3).background(Color.blue.opacity(0.12)).clipShape(Capsule())
                Text(title).font(.system(size: 13, weight: .bold)).lineLimit(1)
                Spacer(minLength: 4)
                Button(pinned ? "已置顶" : "置顶") { togglePin() }.font(.system(size: 12)).foregroundColor(.blue)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Color(.secondarySystemGroupedBackground))

            if !stateText.isEmpty {
                Text(stateText).font(.system(size: 11)).foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 3)
            }

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(messages) { m in
                            MessageCardView(sessionId: sessionId, agentType: agentType, msg: m).id(m.id)
                        }
                        Color.clear.frame(height: 1).id("bottom-anchor")
                    }.padding(.vertical, 6)
                }
                .onChange(of: messages.count) { _ in
                    withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                }
                .onAppear { DispatchQueue.main.async { proxy.scrollTo("bottom-anchor", anchor: .bottom) } }
            }

            HStack(alignment: .bottom, spacing: 8) {
                TextField("给这个 \(MarkdownParser.agentLabel(agentType)) 会话发消息…", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .padding(10).background(Color(.secondarySystemGroupedBackground)).cornerRadius(10)
                let running = sending || messages.contains { $0.isRunningProgress }
                if running {
                    Button("打断") { interrupt() }
                        .font(.system(size: 14, weight: .bold)).foregroundColor(.white)
                        .padding(.horizontal, 12).padding(.vertical, 11).background(Color.red).cornerRadius(10)
                }
                Button(sending ? "…" : "发送") { send() }
                    .font(.system(size: 14, weight: .bold)).foregroundColor(.white)
                    .padding(.horizontal, 16).padding(.vertical, 11).background(running ? Color.gray : Color.blue).cornerRadius(10)
                    .disabled(running)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
        }
        .navigationBarHidden(true)
        .onAppear { load(scrollBottom: true) }
        .onReceive(timer) { _ in
            let intervalIdle = !sending && !messages.contains { $0.isRunningProgress }
            if !intervalIdle || Double(Int.random(in: 0..<3)) < 0.4 { load(scrollBottom: false, quiet: true) }
        }
        .onChange(of: hub.revision) { _ in load(scrollBottom: false, quiet: true) }
    }

    private func load(scrollBottom: Bool, quiet: Bool = false) {
        guard hub.state == .online else { stateText = "连接未就绪，等待重连…"; return }
        hub.rpcDecode(SessionDetailResponse.self, "mwAgentSession", params: ["id": sessionId]) { res in
            DispatchQueue.main.async {
                guard let data = try? res.get() else { return }
                if let s = data.session {
                    self.title = s.title
                    self.agentType = s.agentType
                    self.pinned = s.pinned
                }
                self.messages = data.messages
                self.stateText = self.sending ? "消息发送中，回复实时同步…" : (data.messages.contains { $0.isRunningProgress } ? "正在执行，可在下方打断…" : "")
                self.hub.rpc("mwAgentSessionMarkRead", params: ["id": self.sessionId]) { _ in }
                if self.agentType == "doubao" && data.messages.isEmpty && !self.openedTriggered {
                    self.openedTriggered = true
                    self.hub.rpc("mwAgentSessionOpen", params: ["id": self.sessionId], timeout: 120) { _ in
                        DispatchQueue.main.async { self.load(scrollBottom: true, quiet: true) }
                    }
                }
            }
        }
    }

    private func togglePin() {
        hub.rpc("mwAgentSessionPin", params: ["id": sessionId, "pinned": !pinned]) { res in
            DispatchQueue.main.async { if (try? res.get()) != nil { self.pinned.toggle() } }
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending, hub.state == .online else { return }
        sending = true
        draft = ""
        stateText = "消息发送中，回复实时同步…"
        hub.rpc("mwAgentSessionSend", params: ["id": sessionId, "body": text, "clientMsgId": UUID().uuidString], timeout: 900) { res in
            DispatchQueue.main.async {
                self.sending = false
                self.stateText = ""
                if case .failure(let err) = res {
                    self.stateText = "发送失败：\(err.localizedDescription)"
                }
                self.load(scrollBottom: true, quiet: true)
            }
        }
    }

    private func interrupt() {
        hub.rpc("mwAgentSessionInterrupt", params: ["id": sessionId]) { _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.load(scrollBottom: false, quiet: true) }
        }
    }
}

struct NoticesView: View {
    @EnvironmentObject var hub: HubClient
    @State private var notices: [NoticeItem] = []
    @State private var unread = 0
    private let timer = Timer.publish(every: 5, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            List(notices) { n in
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text((n.read ? "" : "● ") + n.title).font(.system(size: 14, weight: n.read ? .regular : .bold))
                            .foregroundColor(n.read ? .primary : .blue)
                        Spacer()
                        Text(formatTime(n.createdAt)).font(.caption2).foregroundColor(.secondary)
                    }
                    Text(n.body).font(.system(size: 13)).foregroundColor(.secondary)
                }.padding(.vertical, 4)
                .onTapGesture {
                    if !n.read {
                        hub.rpc("mwNoticeRead", params: ["ids": [n.id]]) { _ in DispatchQueue.main.async { self.load() } }
                    }
                }
            }
            .navigationTitle("通知与同步记录")
            .toolbar {
                if unread > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("全部已读") {
                            hub.rpc("mwNoticeRead", params: ["all": true]) { _ in DispatchQueue.main.async { self.load() } }
                        }
                    }
                }
            }
            .onAppear { load() }
            .onReceive(timer) { _ in load() }
            .refreshable { await loadAsync() }
        }
    }

    private func load() {
        guard hub.state == .online else { return }
        hub.rpcDecode(NoticeListResponse.self, "mwNotices", params: ["limit": 80]) { res in
            DispatchQueue.main.async {
                if let r = try? res.get() { self.notices = r.rows; self.unread = r.unread }
            }
        }
    }

    private func loadAsync() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            hub.rpcDecode(NoticeListResponse.self, "mwNotices", params: ["limit": 80]) { res in
                DispatchQueue.main.async {
                    if let r = try? res.get() { self.notices = r.rows; self.unread = r.unread }
                    cont.resume()
                }
            }
        }
    }

    private func formatTime(_ ts: Double) -> String {
        guard ts > 0 else { return "" }
        let fmt = DateFormatter(); fmt.dateFormat = "MM-dd HH:mm"
        return fmt.string(from: Date(timeIntervalSince1970: ts / 1000.0))
    }
}

struct ProfileView: View {
    @EnvironmentObject var hub: HubClient

    var body: some View {
        NavigationStack {
            List {
                Section("连接信息") {
                    LabeledContent("状态", value: hub.state == .online ? "在线" : "未连接")
                    LabeledContent("宿主", value: hub.deviceName)
                    Text(hub.savedWsUrl).font(.caption).foregroundColor(.secondary)
                    LabeledContent("版本", value: "1.0.0 (200)")
                }
                Section("操作") {
                    Button("立即同步会话") {
                        hub.rpc("mwAgentSessionsSync", params: [:], timeout: 120) { _ in }
                    }
                    Button("重新连接") { hub.disconnect(); hub.connectSaved() }
                    Button("解除配对", role: .destructive) { hub.clearSession() }
                }
            }
            .navigationTitle("我的")
        }
    }
}
