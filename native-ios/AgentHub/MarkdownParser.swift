import Foundation

struct AutomationInfo {
    let isInstruction: Bool
    let decision: String
    let body: String
}

enum MdBlock {
    case heading(Int, String)
    case paragraph(String)
    case bullets([String])
    case quote([String])
    case code(String, String)
    case xmlBlock(String)
    case image(String, String)
    case automation(AutomationInfo)
}

enum AutomationParser {
    private static func tagContent(_ tag: String, in text: String) -> String? {
        guard let start = text.range(of: "<\(tag)>")?.upperBound,
              let end = text.range(of: "</\(tag)>", range: start..<text.endIndex)?.lowerBound else { return nil }
        return String(text[start..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func parse(_ raw: String) -> AutomationInfo? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("```") { return nil }
        guard text.contains("<heartbeat>") || text.contains("<external_automation_run>") else { return nil }

        if text.contains("<external_automation_run>"), let outerEnd = text.range(of: "</external_automation_run>")?.lowerBound,
           text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("<external_automation_run>") {
            let inner = String(text[text.startIndex..<outerEnd])
            let scope = (inner.range(of: "<heartbeat>") != nil) ? (inner.components(separatedBy: "<heartbeat>").dropFirst().first ?? inner) : inner
            let instructions = tagContent("instructions", in: scope) ?? tagContent("message", in: scope) ?? scope
            let clean = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !clean.isEmpty else { return nil }
            return AutomationInfo(isInstruction: true, decision: "", body: clean)
        }

        // 查找独立 <heartbeat> 块（行首）
        let lines = text.components(separatedBy: "\n")
        guard let startIdx = lines.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix("<heartbeat>") }),
              let endIdx = lines.indices.last(where: { lines[$0].trimmingCharacters(in: .whitespaces).hasSuffix("</heartbeat>") }), endIdx >= startIdx else { return nil }
        let hbBlock = lines[startIdx...endIdx].joined(separator: "\n")
        guard let decision = tagContent("decision", in: hbBlock), !decision.isEmpty,
              let msg = tagContent("message", in: hbBlock), !msg.isEmpty else { return nil }

        let before = lines[0..<startIdx].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let after = lines[(endIdx + 1)...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let outside = [before, after].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let body = outside.isEmpty ? msg : outside + "\n\n" + msg
        return AutomationInfo(isInstruction: false, decision: decision, body: body)
    }
}

enum MarkdownParser {
    static func parse(_ raw: String) -> [MdBlock] {
        if let auto = AutomationParser.parse(raw) { return [.automation(auto)] }
        let lines = raw.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [MdBlock] = []
        var para: [String] = []
        var bullets: [String] = []
        var quote: [String] = []
        var xmlBuf: [String] = []

        func flushPara() {
            guard !para.isEmpty else { return }
            var textLines: [String] = []
            func flushTextLines() {
                let joined = textLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                if !joined.isEmpty { blocks.append(.paragraph(joined)) }
                textLines.removeAll()
            }
            for sub in para {
                let t = sub.trimmingCharacters(in: .whitespaces)
                if let img = parseImageLine(t) { flushTextLines(); blocks.append(.image(img.0, img.1)) }
                else { textLines.append(sub) }
            }
            flushTextLines()
            para.removeAll()
        }
        func flushBullets() { if !bullets.isEmpty { blocks.append(.bullets(bullets)); bullets.removeAll() } }
        func flushQuote() { if !quote.isEmpty { blocks.append(.quote(quote)); quote.removeAll() } }
        func flushXml() { if !xmlBuf.isEmpty { blocks.append(.xmlBlock(xmlBuf.joined(separator: "\n"))); xmlBuf.removeAll() } }
        func flushAll() { flushPara(); flushBullets(); flushQuote(); flushXml() }

        var i = 0
        while i < lines.count {
            let line = lines[i]
            let t = line.trimmingCharacters(in: .whitespaces)

            if t.hasPrefix("```") || t.hasPrefix("~~~") {
                flushAll()
                let marker = t.hasPrefix("```") ? "```" : "~~~"
                let lang = String(t.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                i += 1
                while i < lines.count && !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(marker) {
                    codeLines.append(lines[i]); i += 1
                }
                let code = codeLines.joined(separator: "\n")
                if lang.lowercased() == "xml" || (lang.isEmpty && looksLikeXml(code)) {
                    blocks.append(.xmlBlock(code))
                } else {
                    blocks.append(.code(lang, code))
                }
                i += 1
                continue
            }
            if t.isEmpty { flushAll(); i += 1; continue }

            if t.hasPrefix("#") {
                let hashes = t.prefix(while: { $0 == "#" }).count
                if hashes <= 4, t.dropFirst(hashes).hasPrefix(" ") {
                    flushAll()
                    blocks.append(.heading(hashes, String(t.dropFirst(hashes + 1))))
                    i += 1; continue
                }
            }
            if t.hasPrefix(">") {
                flushPara(); flushBullets(); flushXml()
                quote.append(String(t.dropFirst()).trimmingCharacters(in: .whitespaces))
                i += 1; continue
            }
            if let b = stripListPrefix(t) {
                flushPara(); flushQuote(); flushXml()
                bullets.append(b); i += 1; continue
            }

            let joinedXml = xmlBuf.joined(separator: "\n")
            let insideOpenBracket: Bool = {
                guard !xmlBuf.isEmpty, let lt = joinedXml.lastIndex(of: "<") else { return false }
                if let gt = joinedXml.lastIndex(of: ">") { return lt > gt }
                return true
            }()
            if t.hasPrefix("<") || insideOpenBracket {
                flushPara(); flushBullets(); flushQuote()
                xmlBuf.append(line); i += 1; continue
            }

            flushBullets(); flushQuote(); flushXml()
            para.append(line)
            i += 1
        }
        flushAll()
        return blocks.isEmpty ? [.paragraph("（空消息）")] : blocks
    }

    private static func parseImageLine(_ t: String) -> (String, String)? {
        guard t.hasPrefix("!["), let altEnd = t.range(of: "]("), let close = t.range(of: ")", options: .backwards) else { return nil }
        guard altEnd.lowerBound < close.lowerBound else { return nil }
        let alt = String(t[t.index(t.startIndex, offsetBy: 2)..<altEnd.lowerBound])
        let src = String(t[altEnd.upperBound..<close.lowerBound]).trimmingCharacters(in: .whitespaces)
        guard !src.isEmpty else { return nil }
        return (src, alt)
    }

    private static func stripListPrefix(_ t: String) -> String? {
        for p in ["- ", "* ", "• "] { if t.hasPrefix(p) { return String(t.dropFirst(p.count)) } }
        return nil
    }

    static func looksLikeXml(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.hasPrefix("<") && t.hasSuffix(">") && t.range(of: "</?[a-zA-Z_]", options: .regularExpression) != nil
    }

    static func agentLabel(_ type: String) -> String {
        switch type.lowercased() {
        case "codex": return "Codex"
        case "doubao": return "豆包"
        case "workbuddy": return "WorkBuddy"
        case "ruyi", "dsh": return "如意"
        default: return type.isEmpty ? "Agent" : type
        }
    }
}
