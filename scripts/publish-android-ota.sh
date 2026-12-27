#!/usr/bin/env bash
# 发布原生 Android OTA 包并原子更新线上更新清单（正确字段为 apkUrl + 字符串 notes）
# 用法: scripts/publish-android-ota.sh <APK路径> <versionCode整数> <versionName> [更新说明文本] [ssh别名]
set -euo pipefail

APK="${1:?缺少 APK 路径}"
VCODE="${2:?缺少 versionCode 整数}"
VNAME="${3:?缺少 versionName}"
NOTES="${4:-体验优化与问题修复}"
HOST_ALIAS="${5:-as}"
[[ -f "$APK" ]] || { echo "APK 文件不存在: $APK" >&2; exit 1; }
REMOTE_DIR="/www/wwwroot/ah-dl/dl"
PUBLIC_BASE="https://ah-relay.kfxh.work/dl"
REMOTE_APK="AgentHub-Native-${VNAME}.apk"

SHA="$(shasum -a 256 "$APK" | awk '{print $1}')"
scp -q "$APK" "${HOST_ALIAS}:${REMOTE_DIR}/${REMOTE_APK}"
ssh "$HOST_ALIAS" "chmod 644 ${REMOTE_DIR}/${REMOTE_APK}"

TMP_JSON="$(mktemp /tmp/native-android-version.XXXXXX.json)"
python3 - "$VCODE" "$VNAME" "${PUBLIC_BASE}/${REMOTE_APK}" "$SHA" "$NOTES" > "$TMP_JSON" <<'PY'
import json, sys
vc, vn, url, sha, notes = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
json.dump({
    "versionCode": int(vc),
    "versionName": vn,
    "apkUrl": url,
    "sha256": sha,
    "notes": notes,
    "force": False,
}, sys.stdout, ensure_ascii=False, indent=2)
PY

scp -q "$TMP_JSON" "${HOST_ALIAS}:${REMOTE_DIR}/native-android-version.json.tmp"
ssh "$HOST_ALIAS" "chmod 644 ${REMOTE_DIR}/native-android-version.json.tmp && cp ${REMOTE_DIR}/native-android-version.json ${REMOTE_DIR}/native-android-version.json.bak-latest 2>/dev/null || true; mv ${REMOTE_DIR}/native-android-version.json.tmp ${REMOTE_DIR}/native-android-version.json"
rm -f "$TMP_JSON"

# 线上强校验：清单 apkUrl 非空、versionCode 正确、SHA 与远端 APK 一致（用 App 的 OkHttp UA 避免被 WAF 拦截）
TMP_VERIFY_APK="$(mktemp /tmp/ah-ota-verify.XXXXXX.apk)"
curl -fsSL -A "okhttp/4.12.0" "${PUBLIC_BASE}/native-android-version.json?t=verify" -o "${TMP_JSON}.online"
ONLINE_APK_URL="$(python3 -c "import json;o=json.load(open('${TMP_JSON}.online'));assert o.get('versionCode')==$VCODE and o.get('apkUrl') and isinstance(o.get('notes'),str),o;print(o['apkUrl'])")"
curl -fsSL -A "okhttp/4.12.0" "$ONLINE_APK_URL" -o "$TMP_VERIFY_APK"
REMOTE_SHA="$(shasum -a 256 "$TMP_VERIFY_APK" | awk '{print $1}')"
rm -f "$TMP_VERIFY_APK" "${TMP_JSON}.online"
if [ "$REMOTE_SHA" != "$SHA" ]; then
  echo "线上 APK SHA 不一致: $REMOTE_SHA != $SHA" >&2
  exit 1
fi
echo "OTA 发布并校验成功: v${VNAME} (${VCODE}) -> ${ONLINE_APK_URL}"
