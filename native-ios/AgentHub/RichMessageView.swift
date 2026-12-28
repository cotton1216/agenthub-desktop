import SwiftUI
import UIKit

struct MarkdownInlineText: View {
    let text: String
    var body: some View {
        if let attr = try? AttributedString(markdown: text, options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            Text(attr)
        } else {
            Text(text)
        }
    }
}

struct CodeCardView: View {
    let label: String
    let code: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label).font(.caption2).foregroundColor(Color(red: 0.62, green: 0.65, blue: 0.7))
                Spacer()
                Button("复制") { UIPasteboard.general.string = code }.font(.caption2).foregroundColor(Color(red: 0.47, green: 0.75, blue: 1))
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundColor(Color(red: 0.9, green: 0.93, blue: 0.95))
                    .textSelection(.enabled)
                    .padding(.top, 2)
            }
        }
        .padding(10)
        .background(Color(red: 0.11, green: 0.14, blue: 0.19))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

struct RichMessageBody: View {
    let sessionId: String
    let bodyText: String
    var extraImages: [String] = []

    var body: some View {
        let blocks = MarkdownParser.parse(bodyText)
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .heading(let lv, let text):
                    MarkdownInlineText(text: text)
                        .font(.system(size: lv == 1 ? 20 : (lv == 2 ? 17 : 15), weight: .bold))
                case .paragraph(let text):
                    MarkdownInlineText(text: text)
                        .font(.system(size: 14.5))
                        .foregroundColor(.primary)
                case .bullets(let items):
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .top, spacing: 6) {
                                Text("•")
                                MarkdownInlineText(text: item)
                            }
                        }
                    }.font(.system(size: 14))
                case .quote(let lines):
                    HStack(spacing: 8) {
                        Rectangle().fill(Color.blue).frame(width: 3)
                        MarkdownInlineText(text: lines.joined(separator: "\n")).font(.system(size: 13.5)).foregroundColor(.secondary)
                    }
                case .code(let lang, let code):
                    CodeCardView(label: lang.isEmpty ? "code" : lang, code: code)
                case .xmlBlock(let xml):
                    CodeCardView(label: "XML", code: xml)
                case .image(let src, _):
                    MessageImageView(sessionId: sessionId, src: src)
                case .automation(let info):
                    AutomationCardView(info: info, sessionId: sessionId)
                }
            }
            ForEach(Array(extraImages.enumerated()), id: \.offset) { _, src in
                MessageImageView(sessionId: sessionId, src: src)
            }
        }
    }
}

struct AutomationCardView: View {
    let info: AutomationInfo
    let sessionId: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(info.isInstruction ? "自动规划指令" : "自动规划")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(info.isInstruction ? Color.purple : Color.blue)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background((info.isInstruction ? Color.purple : Color.blue).opacity(0.14))
                    .clipShape(Capsule())
                if !info.decision.isEmpty {
                    let isNotify = info.decision == "NOTIFY"
                    Text(isNotify ? "需通知" : "静默")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(isNotify ? Color.blue : Color.gray)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background((isNotify ? Color.blue : Color.gray).opacity(0.14))
                        .clipShape(Capsule())
                }
                Spacer()
            }
            MarkdownInlineText(text: info.body).font(.system(size: 14))
        }
        .padding(10)
        .background((info.isInstruction ? Color.purple : Color.blue).opacity(0.07))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke((info.isInstruction ? Color.purple : Color.blue).opacity(0.3), lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

struct MessageImageView: View {
    let sessionId: String
    let src: String
    @State private var loadedImage: UIImage? = nil
    @State private var showFull = false
    @State private var failed = false

    var body: some View {
        Group {
            if let img = loadedImage {
                Image(uiImage: img).resizable().scaledToFit().cornerRadius(8).onTapGesture { showFull = true }
            } else if src.hasPrefix("http://") || src.hasPrefix("https://") {
                AsyncImage(url: URL(string: src)) { phase in
                    switch phase {
                    case .success(let img): img.resizable().scaledToFit().onTapGesture { showFull = true }
                    case .failure: Text("图片加载失败").font(.caption).foregroundColor(.secondary)
                    default: ProgressView().frame(maxWidth: .infinity, minHeight: 80)
                    }
                }
            } else {
                Text(failed ? "图片暂不可用（点击重试）" : "图片加载中…")
                    .font(.caption).foregroundColor(.secondary).padding(12)
                    .background(Color.secondary.opacity(0.08)).cornerRadius(8)
                    .onTapGesture { loadViaRpc(force: true) }
            }
        }
        .onAppear { loadInitial() }
        .fullScreenCover(isPresented: $showFull) {
            ZStack {
                Color.black.ignoresSafeArea()
                if let img = loadedImage {
                    Image(uiImage: img).resizable().scaledToFit()
                } else if let url = URL(string: src) {
                    AsyncImage(url: url) { phase in
                        if let img = phase.image { img.resizable().scaledToFit() }
                    }
                }
                VStack {
                    HStack { Spacer(); Button("关闭") { showFull = false }.foregroundColor(.white).padding(20) }
                    Spacer()
                }
            }
        }
    }

    private func loadInitial() {
        if src.hasPrefix("data:image/") { loadDataUrl(src) }
        else if !src.hasPrefix("http") { loadViaRpc(force: false) }
    }

    private func loadViaRpc(force: Bool) {
        if force { loadedImage = nil }
        HubClient.shared.rpc("mwAgentSessionImage", params: ["src": src, "sessionId": sessionId]) { res in
            Task { @MainActor in
                if let dict = try? res.get(), let urlStr = dict["dataUrl"] as? String {
                    self.loadDataUrl(urlStr)
                } else { self.failed = true }
            }
        }
    }

    private func loadDataUrl(_ s: String) {
        guard let idx = s.range(of: "base64,") else { return }
        let b64 = String(s[idx.upperBound...])
        if let data = Data(base64Encoded: b64), let img = UIImage(data: data) {
            Task { @MainActor in self.loadedImage = img; self.failed = false }
        }
    }
}

struct MessageCardView: View {
    let sessionId: String
    let agentType: String
    let msg: MessageItem
    @State private var expanded = false

    var body: some View {
        HStack {
            if msg.isUser { Spacer(minLength: 24) }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    if msg.isUser {
                        Text("我").font(.system(size: 11, weight: .bold)).foregroundColor(.blue)
                            .padding(.horizontal, 7).padding(.vertical, 2).background(Color.blue.opacity(0.12)).clipShape(Capsule())
                    } else {
                        Text(MarkdownParser.agentLabel(agentType)).font(.system(size: 11, weight: .bold))
                            .foregroundColor(typeColor)
                            .padding(.horizontal, 7).padding(.vertical, 2).background(typeColor.opacity(0.13)).clipShape(Capsule())
                    }
                    if msg.forked {
                        Text("分支代执行").font(.system(size: 10, weight: .bold)).foregroundColor(.orange)
                            .padding(.horizontal, 6).padding(.vertical, 2).background(Color.orange.opacity(0.14)).clipShape(Capsule())
                    }
                    Spacer()
                    Text(formatTime(msg.at)).font(.system(size: 11)).foregroundColor(.secondary)
                }
                if !originText.isEmpty {
                    Text(originText).font(.system(size: 11, weight: .bold)).foregroundColor(.ahAccent)
                }
                if msg.isProgress {
                    let running = msg.status == "running"
                    Button { expanded.toggle() } label: {
                        HStack {
                            Text("\(running ? "⚡" : "✓") \(running ? "正在执行…" : "执行记录")\(msg.stepCount > 0 ? " · \(msg.stepCount) 步" : "")")
                                .font(.system(size: 12)).foregroundColor(running ? .blue : .secondary)
                            Spacer()
                        }
                    }
                    if expanded || running {
                        Text(String(msg.body.prefix(4000))).font(.system(size: 11, design: .monospaced)).foregroundColor(.secondary)
                    }
                } else {
                    RichMessageBody(sessionId: sessionId, bodyText: msg.body, extraImages: msg.inlineImages)
                }
            }
            .padding(12)
            .background(msg.isUser ? Color.blue.opacity(0.10) : Color(.secondarySystemGroupedBackground))
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.primary.opacity(0.06), lineWidth: 0.5))
            if !msg.isUser { Spacer(minLength: 24) }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
    }

    private var originText: String {
        let from = (msg.meta?.fromLabel ?? "").isEmpty ? "来源会话" : (msg.meta?.fromLabel ?? "")
        let target = (msg.meta?.targetLabel ?? "").isEmpty ? "交接目标" : (msg.meta?.targetLabel ?? "")
        switch msg.kind {
        case "handoff-in":
            let srcType = msg.meta?.fromAgentType ?? ""
            return (srcType.isEmpty ? "" : MarkdownParser.agentLabel(srcType) + " · ") + "交接自「\(from)」"
        case "handoff": return "发送至「\(target)」"
        case "receipt": return "来自「\(target)」"
        default: return ""
        }
    }

    private var typeColor: Color {
        switch agentType.lowercased() {
        case "codex": return .blue
        case "doubao": return .green
        case "workbuddy": return .orange
        default: return .purple
        }
    }

    private func formatTime(_ ts: Double) -> String {
        guard ts > 0 else { return "" }
        let fmt = DateFormatter()
        fmt.dateFormat = "MM-dd HH:mm"
        return fmt.string(from: Date(timeIntervalSince1970: ts / 1000.0))
    }
}
