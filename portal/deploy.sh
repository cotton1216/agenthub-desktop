#!/usr/bin/env bash
# 门户一键部署脚本：将 portal/public 同步到宝塔 nginx 的 ah-relay.kfxh.work 下 /portal/ 前缀
# 用法：bash portal/deploy.sh [ssh_host]   （默认 ssh 别名 as）
set -euo pipefail

SSH_HOST="${1:-as}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOMAIN_CONF="/www/server/panel/vhost/nginx/ah-relay.kfxh.work.conf"
REMOTE_ROOT="/www/wwwroot/ah-portal"
STAMP="$(date +%Y%m%d%H%M%S)"

echo "[deploy] 同步静态资源到 ${SSH_HOST}:${REMOTE_ROOT}/portal ..."
ssh "$SSH_HOST" "mkdir -p ${REMOTE_ROOT}/portal"
# 先清理旧静态目录内容再同步，避免删除的页面残留（只操作 ah-portal/portal 子目录，不影响其他目录）
ssh "$SSH_HOST" "rm -rf ${REMOTE_ROOT}/portal/*"
scp -q -r "${HERE}/public/." "$SSH_HOST:${REMOTE_ROOT}/portal/"
ssh "$SSH_HOST" "chmod -R 644 ${REMOTE_ROOT}/portal && find ${REMOTE_ROOT}/portal -type d -exec chmod 755 {} +"

echo "[deploy] 检查并幂等配置 nginx /portal/ location ..."
ssh "$SSH_HOST" "python3 - <<'PY'
from pathlib import Path
import shutil, subprocess, sys

conf = Path('$DOMAIN_CONF')
text = conf.read_text(encoding='utf-8')
bak = Path(str(conf) + '.bak-portal-$STAMP')
shutil.copy2(conf, bak)

start_mark = '# BEGIN project-portal'
end_mark = '# END project-portal'
block = f'''{start_mark}
    location /portal/ {{
        root /www/wwwroot/ah-portal;
        index index.html;
        try_files \$uri \$uri/ /portal/index.html;
    }}
    # 图片/脚本/样式等资源若路径不存在返回真实 404，不回退成 HTML（防破图拿到 text/html）
    location ~* ^/portal/.+\\.(?:png|jpe?g|svg|webp|ico|css|js|json|woff2?)$ {{
        root /www/wwwroot/ah-portal;
        try_files \$uri =404;
    }}
{end_mark}'''

if start_mark in text and end_mark in text:
    i = text.index(start_mark)
    j = text.index(end_mark, i) + len(end_mark)
    new_text = text[:i] + block + text[j:]
else:
    anchor = '    location / {'
    if anchor not in text:
        print('未找到 location / 锚点，终止修改', file=sys.stderr)
        sys.exit(1)
    idx = text.index(anchor)
    new_text = text[:idx] + block + '\n\n' + text[idx:]

if new_text != text:
    conf.write_text(new_text, encoding='utf-8')
    test = subprocess.run(['/www/server/nginx/sbin/nginx', '-t'], capture_output=True, text=True)
    if test.returncode != 0:
        print('nginx -t 失败，正在回滚配置：', test.stderr, file=sys.stderr)
        shutil.copy2(bak, conf)
        sys.exit(1)
    reload_p = subprocess.run(['/www/server/nginx/sbin/nginx', '-s', 'reload'], capture_output=True, text=True)
    if reload_p.returncode != 0:
        print('nginx reload 失败，正在回滚配置：', reload_p.stderr, file=sys.stderr)
        shutil.copy2(bak, conf)
        subprocess.run(['/www/server/nginx/sbin/nginx', '-s', 'reload'])
        sys.exit(1)
    print('nginx 配置已更新并热重载成功')
else:
    print('nginx /portal/ 配置已存在且内容一致，无需变更')
PY"

echo "[deploy] 部署完成，验证线上状态："
for path in "/portal/" "/portal/agenthub" "/portal/agenthub/guide" "/portal/agenthub/releases" "/portal/styles.css" "/portal/projects/agenthub.js"; do
  code="000"
  for i in 1 2 3 4 5; do
    code=$(curl -s -o /dev/null -w "%{http_code}" -A "Mozilla/5.0" "https://ah-relay.kfxh.work${path}")
    [ "$code" = "200" ] && break
    sleep 1
  done
  echo "  https://ah-relay.kfxh.work${path} -> HTTP ${code}"
  [ "$code" = "200" ] || { echo "验证失败：${path}"; exit 1; }
done
echo "[deploy] 全部路由验证通过 ✅"
