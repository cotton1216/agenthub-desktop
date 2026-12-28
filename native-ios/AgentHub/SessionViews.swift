import SwiftUI

struct SessionsView: View {
    @EnvironmentObject var hub: HubClient
    @Namespace private var tabUnderlineNs
    @State private var sessions: [SessionItem] = []
    @State private var filterType = ""
    @State private var unreadOnly = false
    @State private var search = ""
    @State private var unreadCount = 0
    @State private var loading = false
    @State private var dragOffsetX: CGFloat = 0
    @State private var transitionEdge: Edge = .trailing
    @State private var freshListKey = ""

    private let timer = Timer.publish(every: 4, on: .main, in: .common).autoconnect()
    private let tabKeys = ["", "codex", "doubao", "workbuddy", "ruyi", "__unread__"]
    private let tabLabels = ["全部", "Codex", "豆包", "WorkBuddy", "如意", "只看未读"]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 18) {
                        ForEach(tabLabels.indices, id: \.self) { idx in
                            let active = currentTabIndex() == idx
                            Button {
                                selectTab(at: idx)
                            } label: {
                                VStack(spacing: 5) {
                                    Text(tabLabels[idx]).font(.system(size: 13, weight: active ? .semibold : .regular))
                                        .foregroundColor(active ? Color.ahAccent : Color.secondary)
                                    if active {
                                        Capsule().fill(Color.ahAccent).matchedGeometryEffect(id: "underline", in: tabUnderlineNs).frame(height: 2)
                                    } else {
                                        Color.clear.frame(height: 2)
                                    }
                                }
                                .padding(.top, 3)
                            }
                            .buttonStyle(.plain)
                        }
                    }.padding(.horizontal, 14).padding(.top, 8)
                }
                .background(Color.ahSurface)
                Divider()
                Text("共 \(sessions.count) 个会话 · 未读消息 \(unreadCount)")
                    .font(.caption).foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.bottom, 4)

                ZStack {
                    sessionList
                        .id(currentTabIndex())
                        .transition(.asymmetric(
                            insertion: .move(edge: transitionEdge).combined(with: .opacity),
                            removal: .move(edge: transitionEdge == .trailing ? .leading : .trailing).combined(with: .opacity)
                        ))
                }
                .offset(x: dragOffsetX)
                .simultaneousGesture(tabDragGesture)
            }
            .navigationTitle("会话")
            .searchable(text: $search, prompt: "搜索会话标题、目录")
            .onChange(of: search) { _ in load() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("立即同步") { syncNow() }
                }
            }
            .onAppear { restoreListCache(); load() }
            .onReceive(timer) { _ in loadQuiet() }
            .onChange(of: hub.revision) { _ in loadQuiet() }
        }
    }

    private var sessionList: some View {
        List(sessions) { item in
            NavigationLink(destination: SessionDetailView(sessionId: item.id, initialTitle: item.title, initialType: item.agentType)) {
                HStack(alignment: .top, spacing: 11) {
                    Group {
                        if let logoName = logoImageName(item.agentType) {
                            Image(logoName).resizable().scaledToFit()
                        } else {
                            Text(MarkdownParser.agentLabel(item.agentType).prefix(1))
                                .font(.system(size: 14, weight: .semibold)).foregroundColor(.secondary)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .background(Color.secondary.opacity(0.1))
                        }
                    }
                    .frame(width: 38, height: 38)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 5) {
                            Text(item.title).font(.system(size: 15, weight: item.unread > 0 ? .semibold : .medium))
                                .foregroundColor(.primary).lineLimit(1)
                            Spacer(minLength: 4)
                            if item.pinned {
                                Image(systemName: "pin.fill").font(.system(size: 11)).foregroundColor(.secondary)
                            }
                            if item.unread > 0 {
                                Text(item.unread > 99 ? "99+" : "\(item.unread)")
                                    .font(.system(size: 10.5, weight: .semibold)).foregroundColor(.white)
                                    .padding(.horizontal, 6).frame(minHeight: 18)
                                    .background(Color.ahAccent).clipShape(Capsule())
                            }
                        }
                        if !item.snippet.isEmpty {
                            Text(item.snippet).font(.system(size: 12.5)).foregroundColor(.secondary).lineLimit(1)
                        }
                        Text("\(item.messageCount) 条 · \(formatTime(item.updatedAt))").font(.system(size: 11)).foregroundStyle(.tertiary)
                    }
                }.padding(.vertical, 5)
            }
        }
        .listStyle(.plain)
        .refreshable { await refreshAsync() }
    }

    private var tabDragGesture: some Gesture {
        DragGesture(minimumDistance: 22, coordinateSpace: .local)
            .onChanged { value in
                guard abs(value.translation.width) > abs(value.translation.height) * 1.2 else { return }
                let cur = currentTabIndex()
                let atStart = cur == 0 && value.translation.width > 0
                let atEnd = cur == tabKeys.count - 1 && value.translation.width < 0
                let factor: CGFloat = (atStart || atEnd) ? 0.22 : 0.88
                dragOffsetX = value.translation.width * factor
            }
            .onEnded { value in
                let w = UIScreen.main.bounds.width
                let cur = currentTabIndex()
                let dx = value.translation.width
                let velX = value.predictedEndTranslation.width - value.translation.width
                let threshold = max(56, w * 0.16)
                var target = cur
                if (dx <= -threshold || velX <= -1100) && dx < -threshold * 0.3 { target = cur + 1 }
                else if (dx >= threshold || velX >= 1100) && dx > threshold * 0.3 { target = cur - 1 }
                target = max(0, min(tabKeys.count - 1, target))
                withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { dragOffsetX = 0 }
                if target != cur { selectTab(at: target) }
            }
    }

    private func currentTabIndex() -> Int {
        if unreadOnly { return tabKeys.count - 1 }
        let idx = tabKeys.firstIndex(of: filterType) ?? 0
        return idx == tabKeys.count - 1 ? 0 : idx
    }

    private func selectTab(at index: Int) {
        let cur = currentTabIndex()
        guard index != cur, index >= 0, index < tabKeys.count else { return }
        transitionEdge = index > cur ? .trailing : .leading
        withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) {
            if index == tabKeys.count - 1 {
                filterType = ""
                unreadOnly = true
            } else {
                filterType = tabKeys[index]
                unreadOnly = false
            }
        }
        restoreListCache(force: true)
        load()
    }

    private func logoImageName(_ t: String) -> String? {
        switch t.lowercased() {
        case "codex": return "LogoCodex"
        case "doubao": return "LogoDoubao"
        case "workbuddy": return "LogoWorkbuddy"
        case "ruyi", "dsh": return "LogoRuyi"
        default: return nil
        }
    }

    private func listKey() -> String {
        "\(filterType)|\(unreadOnly)|\(search)"
    }

    private func applyListDict(_ dict: [String: Any]) {
        if let r = SessionCacheMerger.decodeList(dict) {
            sessions = r.sessions
            unreadCount = r.unreadSummary?.unreadMessages ?? 0
        }
    }

    private func restoreListCache(force: Bool = false) {
        let key = listKey()
        if let m = SessionLocalCache.shared.memoryList(key) {
            applyListDict(m)
            return
        }
        if !force && !sessions.isEmpty { return }
        SessionLocalCache.shared.loadList(key: key) { cached in
            guard let cached, self.freshListKey != key, self.listKey() == key else { return }
            self.applyListDict(cached)
        }
    }

    private func load() {
        let key = listKey()
        guard hub.state == .online else {
            if !sessions.isEmpty || freshListKey == key { restoreListCache(force: true) }
            return
        }
        if loading { return }
        loading = true
        var params: [String: Any] = [:]
        if !search.isEmpty { params["query"] = search }
        if !filterType.isEmpty { params["agentType"] = filterType }
        if unreadOnly { params["unreadOnly"] = true }
        let paramsCopy = params
        hub.rpc("mwAgentSessions", params: paramsCopy) { res in
            DispatchQueue.main.async {
                self.loading = false
                if case .success(let dict) = res {
                    self.freshListKey = key
                    SessionLocalCache.shared.saveList(key: key, payload: dict)
                    if self.listKey() == key { self.applyListDict(dict) }
                }
            }
        }
    }

    private func loadQuiet() { load() }

    private func refreshAsync() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            var params: [String: Any] = [:]
            if !search.isEmpty { params["query"] = search }
            if !filterType.isEmpty { params["agentType"] = filterType }
            hub.rpcDecode(SessionListResponse.self, "mwAgentSessions", params: params) { res in
                DispatchQueue.main.async {
                    if let r = try? res.get() {
                        self.sessions = r.sessions
                        self.unreadCount = r.unreadSummary?.unreadMessages ?? 0
                    }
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

    private func formatTime(_ ts: Double) -> String {
        let date = Date(timeIntervalSince1970: ts / 1000)
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm"
        return f.string(from: date)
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
    @State private var sessionModel = ""
    @State private var sessionEffort = ""
    @State private var showModelSheet = false
    @State private var showHandoffSheet = false
    @State private var handoffTargets: [HandoffTarget] = []
    @State private var isNearBottom = true
    @State private var newBelowCount = 0
    @State private var pendingScrollBottom = true
    @State private var detailInFlight = false
    @State private var forceFullNext = false
    @State private var cachedRaw: [[String: Any]] = []
    @State private var lastMaxSeq: Int64 = 0
    @State private var restoredCache = false
    @State private var freshArrived = false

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
            HStack(spacing: 8) {
                Button { dismiss() } label: { Image(systemName: "chevron.left").font(.headline) }.foregroundColor(.primary)
                Text(MarkdownParser.agentLabel(agentType)).font(.system(size: 11, weight: .bold))
                    .foregroundColor(.secondary).padding(.horizontal, 7).padding(.vertical, 3).background(Color.secondary.opacity(0.12)).clipShape(Capsule())
                Text(title).font(.system(size: 13, weight: .bold)).lineLimit(1)
                Spacer(minLength: 4)
                Button(pinned ? "已置顶" : "置顶") { togglePin() }.font(.system(size: 12)).foregroundColor(.ahAccent)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Color(.secondarySystemGroupedBackground))

            if agentType == "codex" {
                HStack(spacing: 8) {
                    Button { showModelSheet = true } label: {
                        Text(sessionModel.isEmpty ? "默认模型 ⌄" : "\(sessionModel) ⌄")
                            .font(.system(size: 12, weight: .semibold)).foregroundColor(.ahAccent)
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Color.ahAccent.opacity(0.1)).clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    Button { showModelSheet = true } label: {
                        Text("推理：\(effortTitle(sessionEffort))")
                            .font(.system(size: 12)).foregroundColor(.primary)
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Color.secondary.opacity(0.12)).clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    Spacer()
                    Text("模型与推理强度").font(.system(size: 10.5)).foregroundColor(.secondary)
                }
                .padding(.horizontal, 12).padding(.vertical, 4)
                .background(Color(.secondarySystemGroupedBackground))
            }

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
                            .onAppear { isNearBottom = true; newBelowCount = 0 }
                            .onDisappear { isNearBottom = false }
                    }.padding(.vertical, 6)
                }
                .overlay(alignment: .bottomTrailing) {
                    if !isNearBottom {
                        Button {
                            newBelowCount = 0
                            withAnimation(.easeOut(duration: 0.25)) {
                                proxy.scrollTo("bottom-anchor", anchor: .bottom)
                            }
                        } label: {
                            Text(newBelowCount > 0 ? "↓ \(newBelowCount) 条新消息" : "↓ 回到底部")
                                .font(.system(size: 12, weight: .semibold)).foregroundColor(.ahAccent)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(Color(.systemBackground))
                                .clipShape(Capsule())
                                .shadow(color: Color.black.opacity(0.14), radius: 6, x: 0, y: 2)
                        }
                        .buttonStyle(.plain)
                        .padding(.trailing, 14).padding(.bottom, 10)
                        .transition(.opacity)
                    }
                }
                .animation(.easeInOut(duration: 0.18), value: isNearBottom)
                .onChange(of: messages.count) { _ in
                    if pendingScrollBottom || isNearBottom {
                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        pendingScrollBottom = false
                        isNearBottom = true
                    }
                }
                .onChange(of: messages.last?.body ?? "") { _ in
                    if isNearBottom || pendingScrollBottom {
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        pendingScrollBottom = false
                    }
                }
                .onAppear {
                    DispatchQueue.main.async {
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        isNearBottom = true
                        pendingScrollBottom = false
                    }
                }
            }

            if !handoffTargets.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        Text("＠ 交接自：").font(.system(size: 11, weight: .semibold)).foregroundColor(.secondary)
                        ForEach(handoffTargets) { t in
                            Button {
                                handoffTargets.removeAll { $0.groupKey == t.groupKey && !t.groupKey.isEmpty || $0.id == t.id }
                            } label: {
                                Text("\(t.label)  ×").font(.system(size: 11, weight: .semibold)).foregroundColor(.ahAccent)
                                    .lineLimit(1).padding(.horizontal, 8).padding(.vertical, 4)
                                    .background(Color.ahAccent.opacity(0.1)).clipShape(Capsule())
                            }.buttonStyle(.plain)
                        }
                    }.padding(.horizontal, 10).padding(.top, 6)
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                Button {
                    showHandoffSheet = true
                } label: {
                    Text("＠ 交接").font(.system(size: 12, weight: .semibold))
                        .foregroundColor(handoffTargets.isEmpty ? .primary : .ahAccent)
                        .padding(.horizontal, 9).padding(.vertical, 10)
                        .background(Color(.secondarySystemGroupedBackground)).cornerRadius(10)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(handoffTargets.isEmpty ? Color.primary.opacity(0.08) : Color.ahAccent.opacity(0.5), lineWidth: 0.8))
                }.buttonStyle(.plain)
                TextField(handoffTargets.isEmpty ? "给这个 \(MarkdownParser.agentLabel(agentType)) 会话发消息…" : "输入要交接给所选智能体的任务内容…", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .padding(10).background(Color(.secondarySystemGroupedBackground)).cornerRadius(10)
                let running = sending || messages.contains { $0.isRunningProgress }
                if running {
                    Button("打断") { interrupt() }
                        .font(.system(size: 14, weight: .bold)).foregroundColor(.white)
                        .padding(.horizontal, 12).padding(.vertical, 11).background(Color.red).cornerRadius(10)
                }
                Button(sending ? "…" : (handoffTargets.isEmpty ? "发送" : "派发")) {
                    if handoffTargets.isEmpty { send() } else { dispatchHandoff() }
                }
                    .font(.system(size: 14, weight: .bold)).foregroundColor(.white)
                    .padding(.horizontal, 16).padding(.vertical, 11).background(running ? Color.gray : Color.ahAccent).cornerRadius(10)
                    .disabled(running)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
        }
        .navigationBarHidden(true)
        .sheet(isPresented: $showModelSheet) {
            SessionModelSheet(sessionId: sessionId, sessionModel: $sessionModel, sessionEffort: $sessionEffort) {
                if let m = SessionLocalCache.shared.memoryDetail(sessionId) {
                    SessionLocalCache.shared.saveDetail(id: sessionId, session: m["session"] as? [String: Any], messages: cachedRaw)
                }
            }.environmentObject(hub)
        }
        .sheet(isPresented: $showHandoffSheet) {
            HandoffTargetSheet(sessionId: sessionId, selected: $handoffTargets).environmentObject(hub)
        }
        .onAppear { restoreFromCache(); load(scrollBottom: true) }
        .onReceive(timer) { _ in
            let running = sending || messages.contains { $0.isRunningProgress }
            if running || Int(Date().timeIntervalSince1970) % 3 == 0 { load(scrollBottom: false, quiet: true) }
        }
        .onChange(of: hub.revision) { _ in load(scrollBottom: false, quiet: true) }
    }

    private func effortTitle(_ e: String) -> String {
        let l = sessionEffortLabel(e)
        return e.isEmpty ? "默认" : l
    }

    private func restoreFromCache() {
        guard !restoredCache else { return }
        restoredCache = true
        SessionLocalCache.shared.loadDetail(id: sessionId) { cached in
            guard let cached, self.cachedRaw.isEmpty else { return }
            let raw = cached["messages"] as? [[String: Any]] ?? []
            guard !raw.isEmpty else { return }
            self.cachedRaw = raw
            self.lastMaxSeq = SessionCacheMerger.maxSeq(raw)
            let items = SessionCacheMerger.decodeMessages(raw)
            self.messages = items
            if let s = cached["session"] as? [String: Any] {
                self.applySessionDict(s)
            }
            self.pendingScrollBottom = true
            self.stateText = self.hub.state == .online ? "已显示本地缓存，同步最新中…" : "离线中 · 显示本地缓存"
        }
    }

    private func applySessionDict(_ s: [String: Any]) {
        if let t = s["title"] as? String, !t.isEmpty { title = t }
        if let t = s["agent_type"] as? String, !t.isEmpty { agentType = t }
        if let p = s["pinned"] as? Bool { pinned = p }
        else if let p = (s["pinned"] as? NSNumber)?.intValue { pinned = p == 1 }
        if let m = s["model"] as? String { sessionModel = m }
        if let e = s["effort"] as? String { sessionEffort = e }
    }

    private func load(scrollBottom: Bool, quiet: Bool = false) {
        if scrollBottom { pendingScrollBottom = true }
        guard hub.state == .online else {
            stateText = cachedRaw.isEmpty ? "连接未就绪，等待重连…" : "离线中 · 显示本地缓存"
            return
        }
        if detailInFlight { return }
        detailInFlight = true
        let useFull = forceFullNext
        forceFullNext = false
        let fromSeq = useFull ? Int64(0) : SessionCacheMerger.nextFromSeq(cachedRaw)
        var params: [String: Any] = ["id": sessionId]
        if fromSeq > 0 { params["fromSeq"] = fromSeq }

        hub.rpc("mwAgentSession", params: params, timeout: 25) { res in
            DispatchQueue.main.async {
                self.detailInFlight = false
                guard case .success(let dict) = res else {
                    if !quiet && self.cachedRaw.isEmpty { self.stateText = "加载失败，正在使用本地缓存" }
                    return
                }
                if let s = dict["session"] as? [String: Any] { self.applySessionDict(s) }
                let incoming = dict["messages"] as? [[String: Any]] ?? []
                let total = (dict["totalMessages"] as? NSNumber)?.intValue ?? (fromSeq <= 0 ? incoming.count : 0)
                let minSeq = (dict["minSeq"] as? NSNumber)?.int64Value ?? 0
                let maxSeq = (dict["maxSeq"] as? NSNumber)?.int64Value ?? 0
                let merged = SessionCacheMerger.merge(existing: self.cachedRaw, incoming: incoming, isFull: fromSeq <= 0, totalMessages: total, minSeq: minSeq, maxSeq: maxSeq)
                self.cachedRaw = merged.merged
                self.freshArrived = true
                let items = SessionCacheMerger.decodeMessages(merged.merged)
                let curMax = SessionCacheMerger.maxSeq(merged.merged)
                if self.lastMaxSeq > 0 && curMax > self.lastMaxSeq && !self.isNearBottom {
                    self.newBelowCount = min(99, self.newBelowCount + Int(curMax - self.lastMaxSeq))
                }
                self.lastMaxSeq = curMax
                self.messages = items
                let running = items.contains { $0.isRunningProgress }
                self.stateText = self.sending ? "消息发送中，回复实时同步…" : (running ? "正在执行，可在下方打断…" : "")
                SessionLocalCache.shared.saveDetail(id: self.sessionId, session: dict["session"] as? [String: Any], messages: merged.merged)
                self.hub.rpc("mwAgentSessionMarkRead", params: ["id": self.sessionId]) { _ in }
                if self.agentType == "doubao" && items.isEmpty && !self.openedTriggered {
                    self.openedTriggered = true
                    self.hub.rpc("mwAgentSessionOpen", params: ["id": self.sessionId], timeout: 120) { _ in
                        DispatchQueue.main.async { self.forceFullNext = true; self.load(scrollBottom: true, quiet: true) }
                    }
                }
                if merged.needsFullReload {
                    self.forceFullNext = true
                    DispatchQueue.main.async { self.load(scrollBottom: false, quiet: true) }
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
        pendingScrollBottom = true
        stateText = "消息发送中，回复实时同步…"
        hub.rpc("mwAgentSessionSend", params: ["id": sessionId, "body": text, "clientMsgId": UUID().uuidString], timeout: 900) { res in
            DispatchQueue.main.async {
                self.sending = false
                self.stateText = ""
                if case .failure(let err) = res {
                    self.stateText = "发送失败：\(err.localizedDescription)"
                }
                self.forceFullNext = true
                self.load(scrollBottom: true, quiet: true)
            }
        }
    }

    private func dispatchHandoff() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !handoffTargets.isEmpty, !sending, hub.state == .online else { return }
        sending = true
        pendingScrollBottom = true
        stateText = "正在派发交接…"
        let targets: [[String: String]] = handoffTargets.map { t in
            var one = ["kind": t.kind, "ref": t.ref, "label": t.label, "agentType": t.agentType]
            if !t.sessionId.isEmpty { one["sessionId"] = t.sessionId }
            return one
        }
        hub.rpc("mwAgentHandoffStart", params: [
            "sourceSessionId": sessionId, "body": text, "targets": targets, "clientMsgId": UUID().uuidString
        ], timeout: 120) { res in
            DispatchQueue.main.async {
                self.sending = false
                if case .failure(let err) = res {
                    self.stateText = "交接失败：\(err.localizedDescription)"
                } else {
                    self.draft = ""
                    self.handoffTargets = []
                    self.stateText = "已派发交接，完成后回执会写回当前会话"
                }
                self.forceFullNext = true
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


extension Color {
    static let ahAccent = Color(red: 0x5B / 255, green: 0x4F / 255, blue: 0xE8 / 255)
    static let ahSurface = Color(uiColor: UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0x1C / 255, green: 0x1C / 255, blue: 0x1F / 255, alpha: 1)
            : UIColor.white
    })
}


// MARK: - 本地会话缓存合并与磁盘缓存（增量 fromSeq overlap 合并）

enum SessionCacheMerger {
    static let maxItems = 300
    static let overlap = 50

    static func maxSeq(_ list: [[String: Any]]) -> Int64 {
        var m: Int64 = 0
        for item in list {
            let s: Int64 = (item["seq"] as? NSNumber)?.int64Value ?? Int64(item["seq"] as? Int ?? 0)
            if s > m { m = s }
        }
        return m
    }

    static func nextFromSeq(_ cached: [[String: Any]]) -> Int64 {
        let m = maxSeq(cached)
        if m <= 0 { return 0 }
        return max(1, m - Int64(overlap) + 1)
    }

    static func merge(existing: [[String: Any]], incoming: [[String: Any]], isFull: Bool, totalMessages: Int, minSeq: Int64, maxSeq: Int64) -> (merged: [[String: Any]], needsFullReload: Bool) {
        var bySeq: [Int64: [String: Any]] = [:]
        if !isFull {
            for m in existing {
                let s: Int64 = (m["seq"] as? NSNumber)?.int64Value ?? Int64(m["seq"] as? Int ?? 0)
                if s > 0 { bySeq[s] = m }
            }
        }
        for m in incoming {
            let s: Int64 = (m["seq"] as? NSNumber)?.int64Value ?? Int64(m["seq"] as? Int ?? 0)
            if s > 0 { bySeq[s] = m }
        }
        let keys = bySeq.keys.sorted()
        let kept = keys.count > maxItems ? Array(keys.suffix(maxItems)) : keys
        let merged = kept.compactMap { bySeq[$0] }
        if isFull || totalMessages <= 0 { return (merged, false) }
        let needsFull: Bool
        if totalMessages <= maxItems {
            needsFull = merged.count != totalMessages || (minSeq > 0 && (merged.first.map { ($0["seq"] as? NSNumber)?.int64Value ?? 0 } ?? 0) != minSeq)
        } else {
            needsFull = maxSeq > 0 && (merged.last.map { ($0["seq"] as? NSNumber)?.int64Value ?? 0 } ?? 0) < maxSeq
        }
        return (merged, needsFull)
    }

    static func decodeMessages(_ raw: [[String: Any]]) -> [MessageItem] {
        guard JSONSerialization.isValidJSONObject(raw), let data = try? JSONSerialization.data(withJSONObject: raw) else { return [] }
        return (try? JSONDecoder().decode([MessageItem].self, from: data)) ?? []
    }

    static func decodeList(_ dict: [String: Any]) -> SessionListResponse? {
        guard JSONSerialization.isValidJSONObject(dict), let data = try? JSONSerialization.data(withJSONObject: dict) else { return nil }
        return try? JSONDecoder().decode(SessionListResponse.self, from: data)
    }
}

final class SessionLocalCache {
    static let shared = SessionLocalCache()
    private let ioQueue = DispatchQueue(label: "agenthub.session.cache", qos: .userInitiated)
    private var dirURL: URL? = nil
    private let memoryLock = NSLock()
    private var memDetail: [String: [String: Any]] = [:]
    private var memList: [String: [String: Any]] = [:]

    private init() {
        if let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            let d = base.appendingPathComponent("SessionDetailCache", isDirectory: true)
            try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            dirURL = d
        }
    }

    private func fileName(prefix: String, key: String) -> String {
        let safe = String(key.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : "_" }).prefix(96)
        return "\(prefix)_\(safe).json"
    }

    func memoryDetail(_ id: String) -> [String: Any]? {
        memoryLock.lock(); defer { memoryLock.unlock() }
        return memDetail[id]
    }

    func saveDetail(id: String, session: [String: Any]?, messages: [[String: Any]]) {
        let payload: [String: Any] = [
            "savedAt": Date().timeIntervalSince1970 * 1000,
            "session": session ?? [:],
            "messages": messages,
        ]
        memoryLock.lock()
        if memDetail.count > 40 { memDetail.removeAll(keepingCapacity: true) }
        memDetail[id] = payload
        memoryLock.unlock()
        guard let dir = dirURL, let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        ioQueue.async {
            try? data.write(to: dir.appendingPathComponent(self.fileName(prefix: "d", key: id)), options: .atomic)
            self.trim(prefix: "d_", limit: 40)
        }
    }

    func loadDetail(id: String, completion: @escaping ([String: Any]?) -> Void) {
        if let m = memoryDetail(id) { completion(m); return }
        ioQueue.async {
            var result: [String: Any]? = nil
            if let dir = self.dirURL, let data = try? Data(contentsOf: dir.appendingPathComponent(self.fileName(prefix: "d", key: id))) {
                result = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            }
            if let r = result {
                self.memoryLock.lock(); self.memDetail[id] = r; self.memoryLock.unlock()
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func memoryList(_ key: String) -> [String: Any]? {
        memoryLock.lock(); defer { memoryLock.unlock() }
        return memList[key]
    }

    func saveList(key: String, payload: [String: Any]) {
        memoryLock.lock()
        if memList.count > 24 { memList.removeAll(keepingCapacity: true) }
        memList[key] = payload
        memoryLock.unlock()
        guard let dir = dirURL, let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        ioQueue.async {
            try? data.write(to: dir.appendingPathComponent(self.fileName(prefix: "l", key: key)), options: .atomic)
            self.trim(prefix: "l_", limit: 24)
        }
    }

    func loadList(key: String, completion: @escaping ([String: Any]?) -> Void) {
        if let m = memoryList(key) { completion(m); return }
        ioQueue.async {
            var result: [String: Any]? = nil
            if let dir = self.dirURL, let data = try? Data(contentsOf: dir.appendingPathComponent(self.fileName(prefix: "l", key: key))) {
                result = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            }
            if let r = result {
                self.memoryLock.lock(); self.memList[key] = r; self.memoryLock.unlock()
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func trim(prefix: String, limit: Int) {
        guard let dir = dirURL, let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        let matching = files.filter { $0.lastPathComponent.hasPrefix(prefix) }
        guard matching.count > limit else { return }
        let sorted = matching.sorted { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date.distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date.distantPast
            return da > db
        }
        for url in sorted.dropFirst(limit) { try? FileManager.default.removeItem(at: url) }
    }
}

// MARK: - 会话模型与推理强度选择 Sheet

struct SessionModelOption {
    let id: String
    let name: String
    let desc: String
    let defaultEffort: String
    let efforts: [String]
}

func sessionEffortLabel(_ v: String) -> String {
    switch v {
    case "": return "默认"
    case "none": return "无"
    case "minimal": return "最低"
    case "low": return "低"
    case "medium": return "中"
    case "high": return "高"
    case "xhigh": return "极高"
    case "max": return "最高"
    default: return v
    }
}

struct HandoffTarget: Identifiable, Decodable, Equatable {
    let kind: String
    let ref: String
    let label: String
    let agentType: String
    let subtitle: String
    let sessionId: String?

    var id: String { kind + ":" + ref }
    var groupKey: String {
        if kind == "a2a" { return "a2a:" + ref.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        let type = agentType.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (kind == "new" && ref.hasPrefix("new:") ? String(ref.dropFirst(4)) : "")
            : agentType
        return type.isEmpty ? "" : "type:" + type
    }

    enum CodingKeys: String, CodingKey { case kind, ref, label, agentType, subtitle, sessionId }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)) ?? ""
        ref = (try? c.decode(String.self, forKey: .ref)) ?? ""
        label = (try? c.decode(String.self, forKey: .label)) ?? ref
        agentType = (try? c.decode(String.self, forKey: .agentType)) ?? ""
        subtitle = (try? c.decode(String.self, forKey: .subtitle)) ?? ""
        sessionId = try? c.decode(String.self, forKey: .sessionId)
    }
    init(kind: String, ref: String, label: String, agentType: String, subtitle: String, sessionId: String? = nil) {
        self.kind = kind; self.ref = ref; self.label = label; self.agentType = agentType; self.subtitle = subtitle; self.sessionId = sessionId
    }
}

private struct HandoffTargetsResponse: Decodable {
    let sessions: [HandoffTarget]?
    let newOptions: [HandoffTarget]?
    let a2aAgents: [HandoffTarget]?
}

struct HandoffTargetSheet: View {
    let sessionId: String
    @Binding var selected: [HandoffTarget]
    @EnvironmentObject var hub: HubClient
    @Environment(\.dismiss) private var dismiss
    @State private var sessions: [HandoffTarget] = []
    @State private var newOptions: [HandoffTarget] = []
    @State private var a2aAgents: [HandoffTarget] = []
    @State private var loading = true
    @State private var statusText = "正在加载交接目标…"

    var body: some View {
        NavigationStack {
            List {
                if loading {
                    Text(statusText).font(.caption).foregroundColor(.secondary)
                } else if sessions.isEmpty && newOptions.isEmpty && a2aAgents.isEmpty {
                    Text("没有匹配的交接目标").font(.caption).foregroundColor(.secondary)
                }
                if !sessions.isEmpty {
                    Section("本机会话") {
                        ForEach(sessions) { row($0) }
                    }
                }
                if !newOptions.isEmpty {
                    Section("新建会话") {
                        ForEach(newOptions) { row($0) }
                    }
                }
                if !a2aAgents.isEmpty {
                    Section("外部 A2A 智能体") {
                        ForEach(a2aAgents) { row($0) }
                    }
                }
                if !selected.isEmpty {
                    Section("已选（同一智能体选一个，最多 5 个）") {
                        ForEach(selected) { t in
                            Text(t.label).font(.system(size: 13))
                        }
                    }
                }
            }
            .navigationTitle("＠ 交接给智能体")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
        .onAppear { loadTargets() }
    }

    private func isSelected(_ t: HandoffTarget) -> Bool {
        selected.contains { $0.kind == t.kind && $0.ref == t.ref }
    }

    private func toggle(_ t: HandoffTarget) {
        if isSelected(t) {
            selected.removeAll { $0.kind == t.kind && $0.ref == t.ref }
            return
        }
        if !t.groupKey.isEmpty { selected.removeAll { $0.groupKey == t.groupKey } }
        if selected.count >= 5 {
            statusText = "单次最多同时交接给 5 个不同智能体"
            return
        }
        selected.append(t)
    }

    private func row(_ t: HandoffTarget) -> some View {
        Button { toggle(t) } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(t.kind == "a2a" ? "A2A" : MarkdownParser.agentLabel(t.agentType.isEmpty ? (t.kind == "new" ? String(t.ref.dropFirst(4)) : "codex") : t.agentType))
                            .font(.system(size: 10, weight: .bold)).foregroundColor(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1).background(Color.secondary.opacity(0.12)).clipShape(Capsule())
                        Text(t.label).font(.system(size: 14, weight: .medium)).foregroundColor(.primary).lineLimit(1)
                    }
                    if !t.subtitle.isEmpty {
                        Text(t.subtitle).font(.caption2).foregroundColor(.secondary).lineLimit(1)
                    }
                }
                Spacer()
                if isSelected(t) { Image(systemName: "checkmark").foregroundColor(.ahAccent) }
            }
        }
    }

    private func loadTargets() {
        loading = true
        hub.rpcDecode(HandoffTargetsResponse.self, "mwAgentHandoffTargets", params: ["sourceSessionId": sessionId], timeout: 20) { res in
            DispatchQueue.main.async {
                loading = false
                switch res {
                case .success(let r):
                    sessions = r.sessions ?? []
                    newOptions = r.newOptions ?? []
                    a2aAgents = r.a2aAgents ?? []
                    statusText = ""
                case .failure(let err):
                    statusText = "加载失败：\(err.localizedDescription)"
                }
            }
        }
    }
}

struct SessionModelSheet: View {
    let sessionId: String
    @Binding var sessionModel: String
    @Binding var sessionEffort: String
    let onSaved: () -> Void
    @EnvironmentObject var hub: HubClient
    @Environment(\.dismiss) private var dismiss

    @State private var options: [SessionModelOption] = []
    @State private var loading = true
    @State private var statusText = "正在读取模型目录…"
    @State private var selectedModel = ""
    @State private var selectedEffort = ""
    @State private var manualModel = ""
    @State private var applying = false

    var body: some View {
        NavigationStack {
            List {
                Section("模型") {
                    ForEach(allOptions(), id: \.id) { opt in
                        Button {
                            selectedModel = opt.id
                            if !selectedEffort.isEmpty && !opt.efforts.contains(selectedEffort) {
                                selectedEffort = opt.defaultEffort
                            }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(opt.name.isEmpty ? opt.id : opt.name).font(.system(size: 15, weight: .medium)).foregroundColor(.primary)
                                    if !opt.desc.isEmpty {
                                        Text(opt.desc).font(.caption).foregroundColor(.secondary).lineLimit(2)
                                    }
                                }
                                Spacer()
                                if selectedModel == opt.id {
                                    Image(systemName: "checkmark").foregroundColor(.ahAccent)
                                }
                            }
                        }
                    }
                    HStack(spacing: 8) {
                        TextField("自定义模型 ID（可选）", text: $manualModel).font(.system(size: 13))
                    }
                }
                Section("推理强度") {
                    let effs = currentEfforts()
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                        ForEach(effs, id: \.self) { e in
                            Button(sessionEffortLabel(e)) { selectedEffort = e }
                                .font(.system(size: 13, weight: selectedEffort == e ? .bold : .regular))
                                .foregroundColor(selectedEffort == e ? .white : .primary)
                                .frame(maxWidth: .infinity, minHeight: 32)
                                .background(selectedEffort == e ? Color.ahAccent : Color.secondary.opacity(0.12))
                                .clipShape(Capsule())
                        }
                    }.padding(.vertical, 4)
                }
            }
            .navigationTitle("切换模型与强度")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(applying ? "应用中…" : "应用") { apply() }.disabled(applying)
                }
            }
            .safeAreaInset(edge: .bottom) {
                Text(statusText).font(.caption).foregroundColor(.secondary).padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color(.systemBackground))
            }
        }
        .onAppear {
            selectedModel = sessionModel
            selectedEffort = sessionEffort
            loadCatalog()
        }
    }

    private func allOptions() -> [SessionModelOption] {
        var list = [SessionModelOption(id: "", name: "默认模型（跟随 Codex 配置）", desc: "使用账号默认模型与默认推理强度", defaultEffort: "", efforts: ["low", "medium", "high", "xhigh", "max"])]
        if !selectedModel.isEmpty && !options.contains(where: { $0.id == selectedModel }) {
            list.append(SessionModelOption(id: selectedModel, name: selectedModel, desc: "当前自定义模型", defaultEffort: "medium", efforts: ["low", "medium", "high", "xhigh", "max"]))
        }
        list.append(contentsOf: options)
        return list
    }

    private func currentEfforts() -> [String] {
        let found = allOptions().first { $0.id == selectedModel }
        let base = found?.efforts ?? ["low", "medium", "high", "xhigh", "max"]
        return [""] + base
    }

    private func loadCatalog() {
        hub.rpc("mwAgentSessionModels", params: ["refresh": false], timeout: 30) { res in
            DispatchQueue.main.async {
                loading = false
                guard case .success(let dict) = res, let arr = dict["models"] as? [[String: Any]] else {
                    statusText = "获取模型目录失败，可在上方手动输入模型 ID"
                    return
                }
                var parsed: [SessionModelOption] = []
                for item in arr {
                    let id = (item["id"] as? String) ?? ""
                    guard !id.isEmpty else { continue }
                    let name = (item["name"] as? String) ?? id
                    let desc = (item["description"] as? String) ?? ""
                    let defEff = (item["defaultEffort"] as? String) ?? "medium"
                    var effs = (item["efforts"] as? [String]) ?? []
                    if !effs.contains(defEff) { effs.append(defEff) }
                    parsed.append(SessionModelOption(id: id, name: name, desc: desc, defaultEffort: defEff, efforts: effs))
                }
                options = parsed
                statusText = (dict["stale"] as? Bool) == true ? "在线目录暂不可达，使用缓存模型目录" : "已加载 \(parsed.count) 个 Codex 模型，切换后下一条消息生效"
            }
        }
    }

    private func apply() {
        applying = true
        let finalModel = manualModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? selectedModel : manualModel.trimmingCharacters(in: .whitespacesAndNewlines)
        hub.rpc("mwAgentSessionSetModel", params: ["id": sessionId, "model": finalModel, "effort": selectedEffort], timeout: 15) { res in
            DispatchQueue.main.async {
                applying = false
                switch res {
                case .success:
                    sessionModel = finalModel
                    sessionEffort = selectedEffort
                    onSaved()
                    dismiss()
                case .failure(let err):
                    statusText = "保存失败：\(err.localizedDescription)"
                }
            }
        }
    }
}
