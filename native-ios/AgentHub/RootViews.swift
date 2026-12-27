import SwiftUI
import VisionKit

struct RootView: View {
    @EnvironmentObject var hub: HubClient

    var body: some View {
        if hub.hasSession {
            MainTabView()
                .onAppear { if hub.state != .online { hub.connectSaved() } }
        } else {
            PairView()
        }
    }
}

struct PairView: View {
    @EnvironmentObject var hub: HubClient
    @State private var link = ""
    @State private var manualServer = ""
    @State private var manualHostDeviceId = ""
    @State private var showScanner = false
    @State private var message = "扫码或粘贴电脑端「手机接入」的配对链接。"

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack {
                        Image("AppLogo").resizable().scaledToFit()
                            .frame(width: 72, height: 72)
                            .clipShape(RoundedRectangle(cornerRadius: 17, style: .continuous))
                        Spacer()
                    }.padding(.top, 24)
                    Text("连接你的 AgentHub").font(.system(size: 25, weight: .bold))
                    Text(message).font(.system(size: 13.5)).foregroundColor(.secondary)

                    VStack(alignment: .leading, spacing: 12) {
                        Button { showScanner = true } label: {
                            HStack { Spacer(); Label("扫码配对", systemImage: "qrcode.viewfinder").font(.headline); Spacer() }
                                .padding(12).background(Color.ahAccent).foregroundColor(.white).cornerRadius(10)
                        }

                        Text("配对链接（推荐）").font(.caption).foregroundColor(.secondary)
                        TextField("粘贴配对链接，如 http://192.168.x.x:43821/?pair=...", text: $link, axis: .vertical)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(10).background(Color(.systemGroupedBackground)).cornerRadius(8)

                        Text("局域网地址（选填，纯配对码直连时用，如 192.168.1.8:43821）").font(.caption).foregroundColor(.secondary)
                        TextField("选填", text: $manualServer)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(10).background(Color(.systemGroupedBackground)).cornerRadius(8)

                        Text("公网中继宿主 deviceId（选填，纯配对码走中继时用）").font(.caption).foregroundColor(.secondary)
                        TextField("选填", text: $manualHostDeviceId)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(10).background(Color(.systemGroupedBackground)).cornerRadius(8)

                        Button { startPair() } label: {
                            HStack { Spacer(); Text("连接并配对").font(.headline); Spacer() }
                                .padding(12).background(Color.blue.opacity(0.14)).cornerRadius(10)
                        }
                    }
                    .padding(16)
                    .background(Color(.secondarySystemGroupedBackground))
                    .cornerRadius(14)

                    Text("提示：电脑端打开 AgentHub →「手机接入」可查看局域网与公网中继两个二维码/链接。")
                        .font(.caption).foregroundColor(.secondary)
                }
                .padding(22)
            }
            .navigationBarHidden(true)
            .sheet(isPresented: $showScanner) {
                ScannerSheet { text in
                    showScanner = false
                    link = text
                    startPair()
                }
            }
        }
    }

    private func startPair() {
        guard let target = PairTarget.parse(input: link, manualServer: manualServer, manualHostDeviceId: manualHostDeviceId) else {
            message = "配对参数不完整：请扫码、粘贴完整配对链接，或补填局域网地址/宿主ID。"
            return
        }
        message = "正在连接 \(target.wsUrl) …"
        hub.pair(target: target)
    }
}

struct ScannerSheet: View {
    let onCode: (String) -> Void
    var body: some View {
        if DataScannerViewController.isSupported {
            DataScannerRepresentable(onCode: onCode)
        } else {
            VStack(spacing: 12) {
                Text("当前设备不支持实时扫码（模拟器）")
                Button("关闭") { onCode("") }
            }
        }
    }
}

struct DataScannerRepresentable: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isHighlightingEnabled: true
        )
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }

    func updateUIViewController(_ uiViewController: DataScannerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        private var fired = false
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !fired, let first = addedItems.first, case .barcode(let barcode) = first,
                  let payload = barcode.payloadStringValue, !payload.isEmpty else { return }
            fired = true
            DispatchQueue.main.async { self.onCode(payload) }
        }
    }
}

struct MainTabView: View {
    @EnvironmentObject var hub: HubClient

    var body: some View {
        TabView {
            SessionsView()
                .tabItem { Label("会话", systemImage: "bubble.left.and.bubble.right") }
            NoticesView()
                .tabItem { Label("通知", systemImage: "bell") }
            ProfileView()
                .tabItem { Label("我的", systemImage: "person.crop.circle") }
        }
        .tint(Color.ahAccent)
    }
}
