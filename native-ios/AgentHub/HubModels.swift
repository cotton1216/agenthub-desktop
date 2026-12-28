import Foundation

struct SessionItem: Identifiable, Decodable {
    let id: String
    let agentType: String
    let title: String
    let cwd: String
    let updatedAt: Double
    let messageCount: Int
    let pinned: Bool
    let unread: Int
    let snippet: String
    let model: String
    let effort: String

    enum CodingKeys: String, CodingKey {
        case id
        case agentType = "agent_type"
        case title, cwd
        case updatedAt = "updated_at"
        case messageCount = "message_count"
        case pinned, unread, snippet, model, effort
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        agentType = (try? c.decode(String.self, forKey: .agentType)) ?? ""
        title = (try? c.decode(String.self, forKey: .title)) ?? "未命名会话"
        cwd = (try? c.decode(String.self, forKey: .cwd)) ?? ""
        updatedAt = (try? c.decode(Double.self, forKey: .updatedAt)) ?? 0
        messageCount = (try? c.decode(Int.self, forKey: .messageCount)) ?? 0
        if let b = try? c.decode(Bool.self, forKey: .pinned) { pinned = b }
        else { pinned = ((try? c.decode(Int.self, forKey: .pinned)) ?? 0) == 1 }
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        snippet = (try? c.decode(String.self, forKey: .snippet)) ?? ""
        model = (try? c.decode(String.self, forKey: .model)) ?? ""
        effort = (try? c.decode(String.self, forKey: .effort)) ?? ""
    }
}

struct UnreadSummary: Decodable {
    let unreadMessages: Int
    enum CodingKeys: String, CodingKey { case unreadMessages }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        unreadMessages = (try? c.decode(Int.self, forKey: .unreadMessages)) ?? 0
    }
}

struct SessionListResponse: Decodable {
    let sessions: [SessionItem]
    let unreadSummary: UnreadSummary?
}

struct MessageMeta: Decodable {
    let status: String
    let forked: Bool
    let steps: [JSONValue]?
    let images: [ImageItem]?
    let fromLabel: String
    let fromAgentType: String
    let targetLabel: String

    enum CodingKeys: String, CodingKey { case status, forked, steps, images, fromLabel, fromAgentType, targetLabel }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = (try? c.decode(String.self, forKey: .status)) ?? ""
        forked = (try? c.decode(Bool.self, forKey: .forked)) ?? false
        steps = try? c.decode([JSONValue].self, forKey: .steps)
        images = try? c.decode([ImageItem].self, forKey: .images)
        fromLabel = (try? c.decode(String.self, forKey: .fromLabel)) ?? ""
        fromAgentType = (try? c.decode(String.self, forKey: .fromAgentType)) ?? ""
        targetLabel = (try? c.decode(String.self, forKey: .targetLabel)) ?? ""
    }
}

enum JSONValue: Decodable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let v = try? c.decode(String.self) { self = .string(v); return }
        if let v = try? c.decode(Double.self) { self = .number(v); return }
        if let v = try? c.decode(Bool.self) { self = .bool(v); return }
        if let v = try? c.decode([String: JSONValue].self) { self = .object(v); return }
        if let v = try? c.decode([JSONValue].self) { self = .array(v); return }
        self = .null
    }
}

enum ImageItem: Decodable {
    case src(String)
    var srcValue: String { if case .src(let s) = self { return s }; return "" }
    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), let s = try? single.decode(String.self) {
            self = .src(s); return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self = .src((try? c.decode(String.self, forKey: .src)) ?? "")
    }
    enum CodingKeys: String, CodingKey { case src }
}

struct MessageItem: Identifiable, Decodable {
    let id: String
    let seq: Int64
    let role: String
    let kind: String
    let body: String
    let at: Double
    let meta: MessageMeta?

    var isUser: Bool { role == "user" }
    var isProgress: Bool { kind == "progress" }
    var isRunningProgress: Bool { kind == "progress" && meta?.status == "running" }
    var status: String { meta?.status ?? "" }
    var forked: Bool { meta?.forked ?? false }
    var stepCount: Int { meta?.steps?.count ?? 0 }
    var inlineImages: [String] {
        (meta?.images ?? []).map { $0.srcValue }.filter { $0.hasPrefix("data:image/") }
    }

    enum CodingKeys: String, CodingKey { case id, seq, role, kind, body, at, meta }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        seq = (try? c.decode(Int64.self, forKey: .seq)) ?? 0
        role = (try? c.decode(String.self, forKey: .role)) ?? ""
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "chat"
        body = (try? c.decode(String.self, forKey: .body)) ?? ""
        at = (try? c.decode(Double.self, forKey: .at)) ?? 0
        meta = try? c.decode(MessageMeta.self, forKey: .meta)
    }
}

struct SessionDetailResponse: Decodable {
    let session: SessionItem?
    let messages: [MessageItem]
    let totalMessages: Int
    let minSeq: Int64
    let maxSeq: Int64
    enum CodingKeys: String, CodingKey { case session, messages, totalMessages, minSeq, maxSeq }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        session = try? c.decode(SessionItem.self, forKey: .session)
        messages = (try? c.decode([MessageItem].self, forKey: .messages)) ?? []
        totalMessages = (try? c.decode(Int.self, forKey: .totalMessages)) ?? 0
        minSeq = (try? c.decode(Int64.self, forKey: .minSeq)) ?? 0
        maxSeq = (try? c.decode(Int64.self, forKey: .maxSeq)) ?? 0
    }
}

struct NoticeItem: Identifiable, Decodable {
    let id: String
    let title: String
    let body: String
    let createdAt: Double
    let read: Bool

    enum CodingKeys: String, CodingKey { case id, title, body, createdAt = "created_at", readAt = "read_at" }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        body = (try? c.decode(String.self, forKey: .body)) ?? ""
        createdAt = (try? c.decode(Double.self, forKey: .createdAt)) ?? 0
        if let v = try? c.decode(JSONValue.self, forKey: .readAt) {
            switch v {
            case .null: read = false
            case .string(let s): read = !s.isEmpty && s != "0"
            case .number(let n): read = n > 0
            default: read = false
            }
        } else { read = false }
    }
}

struct NoticeListResponse: Decodable {
    let rows: [NoticeItem]
    let unread: Int
}
