import Foundation
import SwiftUI

enum HubConnState {
    case needPair, connecting, pairing, online, hostOffline, disconnected
}

struct HubError: Error, LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct PairTarget {
    let useRelay: Bool
    let wsUrl: String
    let hostDeviceId: String
    let code: String

    static let defaultRelay = "wss://ah-relay.kfxh.work/ws/mobile"

    static func parse(input: String, manualServer: String = "", manualHostDeviceId: String = "") -> PairTarget? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if text.contains("://"), let comps = URLComponents(string: text) {
            var params: [String: String] = [:]
            for item in comps.queryItems ?? [] { params[item.name] = item.value }
            guard let code = params["pair"], !code.isEmpty else { return nil }
            let hostId = (params["deviceId"] ?? manualHostDeviceId.trimmingCharacters(in: .whitespaces)).isEmpty ? manualHostDeviceId.trimmingCharacters(in: .whitespaces) : (params["deviceId"] ?? "")
            if !hostId.isEmpty {
                let relayWs = (params["hostWs"]?.hasPrefix("ws") == true) ? params["hostWs"]! : "\(comps.scheme == "https" ? "wss" : "ws")://\(comps.host ?? "ah-relay.kfxh.work")\(comps.port != nil ? ":\(comps.port!)" : "")/ws/mobile"
                return PairTarget(useRelay: true, wsUrl: relayWs, hostDeviceId: hostId, code: code)
            }
            let scheme = comps.scheme == "https" ? "wss" : "ws"
            let wsUrl = "\(scheme)://\(comps.host ?? "")\(comps.port != nil ? ":\(comps.port!)" : "")/ws"
            return PairTarget(useRelay: false, wsUrl: wsUrl, hostDeviceId: "", code: code)
        }
        // 纯配对码
        let code = text.replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
        guard code.count >= 4, code.rangeOfCharacter(from: CharacterSet.alphanumerics.inverted) == nil else { return nil }
        let manual = manualServer.trimmingCharacters(in: .whitespacesAndNewlines)
        if !manual.isEmpty {
            let m = manual.hasPrefix("http") ? manual : "http://\(manual)"
            guard let u = URLComponents(string: m), let host = u.host else { return nil }
            let scheme = u.scheme == "https" ? "wss" : "ws"
            return PairTarget(useRelay: false, wsUrl: "\(scheme)://\(host)\(u.port != nil ? ":\(u.port!)" : "")/ws", hostDeviceId: "", code: code)
        }
        let hid = manualHostDeviceId.trimmingCharacters(in: .whitespaces)
        if !hid.isEmpty {
            return PairTarget(useRelay: true, wsUrl: defaultRelay, hostDeviceId: hid, code: code)
        }
        return nil
    }
}

final class HubClient: ObservableObject {
    static let shared = HubClient()

    @Published var state: HubConnState = .needPair
    @Published var statusDetail: String = ""
    @Published var hasSession: Bool = false
    @Published var revision: Int = 0

    private let defaults = UserDefaults.standard
    private var task: URLSessionWebSocketTask?
    private var wantConnected = false
    private var manualClose = false
    private var reconnectAttempt = 0
    private var lastRxAt = Date()
    private var rpcSeq = 1
    private var pending: [Int: (Result<[String: Any], Error>) -> Void] = [:]
    private var pendingTimeouts: [Int: DispatchWorkItem] = [:]
    private var pingTimer: Timer?
    private var pendingPairTarget: PairTarget?

    var token: String { defaults.string(forKey: "ah_token") ?? "" }
    var savedWsUrl: String { defaults.string(forKey: "ah_ws_url") ?? "" }
    var savedUseRelay: Bool { defaults.bool(forKey: "ah_use_relay") }
    var savedHostDeviceId: String { defaults.string(forKey: "ah_host_device_id") ?? "" }
    var deviceName: String { defaults.string(forKey: "ah_device_name") ?? "桌面" }

    private init() {
        hasSession = !token.isEmpty && !savedWsUrl.isEmpty
    }

    func connectSaved() {
        guard hasSession else { state = .needPair; return }
        connectTo(wsUrl: savedWsUrl, useRelay: savedUseRelay, hostDeviceId: savedHostDeviceId, pairCode: nil)
    }

    func pair(target: PairTarget) {
        pendingPairTarget = target
        defaults.set(target.wsUrl, forKey: "ah_ws_url")
        defaults.set(target.useRelay, forKey: "ah_use_relay")
        defaults.set(target.hostDeviceId, forKey: "ah_host_device_id")
        connectTo(wsUrl: target.wsUrl, useRelay: target.useRelay, hostDeviceId: target.hostDeviceId, pairCode: target.code)
    }

    private func connectTo(wsUrl: String, useRelay: Bool, hostDeviceId: String, pairCode: String?) {
        guard let url = URL(string: wsUrl) else {
            state = .needPair; statusDetail = "无效的 WS 地址"; return
        }
        manualClose = false
        wantConnected = true
        reconnectAttempt = 0
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        failAll("连接已重置")

        state = pairCode != nil ? .pairing : .connecting
        statusDetail = wsUrl

        let t = URLSession.shared.webSocketTask(with: url)
        task = t
        t.resume()

        if useRelay && !hostDeviceId.isEmpty {
            sendRaw(["type": "connect-host", "deviceId": hostDeviceId])
        }
        if let code = pairCode {
            sendRaw(["type": "pair", "code": code, "name": "iPhone 原生客户端"])
        } else {
            var hello: [String: Any] = ["type": "hello", "token": token]
            let seq = defaults.integer(forKey: "ah_last_seq")
            if seq > 0 { hello["afterSeq"] = seq }
            sendRaw(hello)
        }
        startPing()
        receiveLoop(on: t)
    }

    private func receiveLoop(on t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.task === t else { return }
                self.lastRxAt = Date()
                switch result {
                case .failure(let err):
                    self.handleDisconnect("连接断开: \(err.localizedDescription)")
                    return
                case .success(let message):
                    if case .string(let str) = message, let data = str.data(using: .utf8),
                       let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        self.handleFrame(obj)
                    }
                    self.receiveLoop(on: t)
                }
            }
        }
    }

    private func handleFrame(_ msg: [String: Any]) {
        guard let type = msg["type"] as? String else { return }
        switch type {
        case "paired":
            if let tok = msg["token"] as? String, !tok.isEmpty {
                defaults.set(tok, forKey: "ah_token")
                defaults.set(msg["mobileDeviceId"] as? String ?? "", forKey: "ah_mobile_device_id")
                if let did = msg["deviceId"] as? String, !did.isEmpty { defaults.set(did, forKey: "ah_host_device_id") }
                pendingPairTarget = nil
                reconnectAttempt = 0
                hasSession = true
                state = .online
                statusDetail = "已配对"
                revision &+= 1
            }
        case "hello-ok":
            defaults.set(msg["deviceName"] as? String ?? "桌面", forKey: "ah_device_name")
            reconnectAttempt = 0
            state = .online
            statusDetail = "已连接"
            revision &+= 1
        case "rpc-res":
            guard let id = msg["id"] as? Int else { return }
            let cb = pending.removeValue(forKey: id)
            if let item = pendingTimeouts.removeValue(forKey: id) { item.cancel() }
            if let err = msg["error"] as? String, !err.isEmpty {
                cb?(.failure(HubError(message: err)))
            } else {
                cb?(.success(msg["data"] as? [String: Any] ?? [:]))
            }
        case "pong":
            break
        case "event":
            if let seq = msg["seq"] as? Int, seq > 0 { defaults.set(seq, forKey: "ah_last_seq") }
            revision &+= 1
        case "resync":
            revision &+= 1
        case "host-offline":
            state = .hostOffline
            statusDetail = msg["error"] as? String ?? "桌面端离线"
        case "error", "auth-error":
            let err = msg["error"] as? String ?? "连接被拒绝"
            if pendingPairTarget != nil {
                pendingPairTarget = nil
                wantConnected = false
                state = .needPair
                statusDetail = err
            } else {
                clearSession(resetState: false)
                state = .needPair
                statusDetail = err
            }
        default:
            break
        }
    }

    private func handleDisconnect(_ reason: String) {
        guard wantConnected, !manualClose else { return }
        failAll(reason)
        if pendingPairTarget != nil {
            pendingPairTarget = nil
            wantConnected = false
            state = .needPair
            statusDetail = reason
            return
        }
        state = .connecting
        statusDetail = reason
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        reconnectAttempt += 1
        let delay = min(15.0, pow(2.0, Double(min(reconnectAttempt - 1, 4))))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.wantConnected, !self.manualClose else { return }
            if self.hasSession { self.connectSaved() }
        }
    }

    private func startPing() {
        pingTimer?.invalidate()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                if Date().timeIntervalSince(self.lastRxAt) > 60 {
                    self.task?.cancel(with: .normalClosure, reason: nil)
                } else {
                    self.sendRaw(["type": "ping", "t": Int(Date().timeIntervalSince1970 * 1000)])
                }
            }
        }
    }

    private func sendRaw(_ dict: [String: Any]) {
        guard let t = task, let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else { return }
        t.send(.string(str)) { _ in }
    }

    func rpc(_ method: String, params: [String: Any] = [:], timeout: TimeInterval = 25, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        let id = rpcSeq
        rpcSeq += 1
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor in
                guard let self, let cb = self.pending.removeValue(forKey: id) else { return }
                self.pendingTimeouts.removeValue(forKey: id)
                cb(.failure(HubError(message: "请求超时，请检查网络")))
            }
        }
        pending[id] = completion
        pendingTimeouts[id] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
        sendRaw(["type": "rpc", "id": id, "method": method, "params": params])
    }

    func rpcDecode<T: Decodable>(_ type: T.Type, _ method: String, params: [String: Any] = [:], timeout: TimeInterval = 25, completion: @escaping (Result<T, Error>) -> Void) {
        rpc(method, params: params, timeout: timeout) { result in
            switch result {
            case .failure(let e): completion(.failure(e))
            case .success(let dict):
                do {
                    let data = try JSONSerialization.data(withJSONObject: dict)
                    let obj = try JSONDecoder().decode(T.self, from: data)
                    completion(.success(obj))
                } catch {
                    completion(.failure(error))
                }
            }
        }
    }

    func disconnect() {
        manualClose = true
        wantConnected = false
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        pingTimer?.invalidate()
        failAll("已断开")
        state = .disconnected
    }

    func clearSession(resetState: Bool = true) {
        defaults.removeObject(forKey: "ah_token")
        defaults.removeObject(forKey: "ah_last_seq")
        hasSession = false
        disconnect()
        if resetState { state = .needPair }
    }

    private func failAll(_ message: String) {
        let cbs = pending.values
        pending.removeAll()
        for item in pendingTimeouts.values { item.cancel() }
        pendingTimeouts.removeAll()
        for cb in cbs { cb(.failure(HubError(message: message))) }
    }
}
