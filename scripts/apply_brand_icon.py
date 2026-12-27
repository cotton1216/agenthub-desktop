#!/usr/bin/env python3
"""AgentHub 多端品牌图标一键生成脚本（纯 Python 标准库 + 本机 Chrome + SVG 母版）。

用法：
    python3 scripts/apply_brand_icon.py d1|d2|d3|d4

产出：
  - build/icon.png（1024，透明圆角 squircle，供 electron-builder 与 Dock）
  - native-android：mipmap-anydpi-v26 自适应图标 + 渐变背景 + 各密度前景/兼容 PNG，Manifest 改 @mipmap/ic_launcher
  - native-ios：Assets.xcassets/AppIcon.appiconset（全套尺寸，RGB 无 alpha）并配置 project.pbxproj
  - portal/public/assets/icon.png（门户 favicon / touch icon）
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
BRAND_DIR = ROOT / 'brand' / 'icons'

VARIANTS = {
    'd1': {'file': 'd1-stacks.svg', 'name': '叠层中枢', 'bg': ('#292D48', '#171A2C', '#0E0F1B'), 'fg_scale': 0.68},
    'd2': {'file': 'd2-orbit.svg', 'name': '星轨中枢', 'bg': ('#252A46', '#14172B', '#0B0C17'), 'fg_scale': 0.62},
    'd3': {'file': 'd3-prism.svg', 'name': '棱镜星芒', 'bg': ('#7C6FF7', '#5B4FE8', '#3730A3'), 'fg_scale': 0.66},
    'd4': {'file': 'd4-link.svg', 'name': '交织纽带', 'bg': ('#232840', '#182038', '#0F1120'), 'fg_scale': 0.68},
}

ANDROID_DENSITIES = [('mdpi', 48, 108), ('hdpi', 72, 162), ('xhdpi', 96, 216), ('xxhdpi', 144, 324), ('xxxhdpi', 192, 432)]

IOS_ICONS = [
    ('iphone', '20x20', '2x', 40), ('iphone', '20x20', '3x', 60),
    ('iphone', '29x29', '2x', 58), ('iphone', '29x29', '3x', 87),
    ('iphone', '40x40', '2x', 80), ('iphone', '40x40', '3x', 120),
    ('iphone', '60x60', '2x', 120), ('iphone', '60x60', '3x', 180),
    ('ipad', '20x20', '1x', 20), ('ipad', '20x20', '2x', 40),
    ('ipad', '29x29', '1x', 29), ('ipad', '29x29', '2x', 58),
    ('ipad', '40x40', '1x', 40), ('ipad', '40x40', '2x', 80),
    ('ipad', '76x76', '1x', 76), ('ipad', '76x76', '2x', 152),
    ('ipad', '83.5x83.5', '2x', 167),
    ('ios-marketing', '1024x1024', '1x', 1024),
]


def find_chrome() -> str:
    candidates = [
        os.environ.get('CHROME_BIN', ''),
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        shutil.which('google-chrome') or '',
        shutil.which('chromium') or '',
        shutil.which('chromium-browser') or '',
    ]
    for c in candidates:
        if c and pathlib.Path(c).exists():
            return c
    raise SystemExit('未找到 Chrome/Chromium，请设置 CHROME_BIN 环境变量')


def render_svg(chrome: str, svg: str, out: pathlib.Path, size: int, transparent: bool = False) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    import base64
    b64 = base64.b64encode(svg.encode('utf-8')).decode('ascii')
    bg = 'transparent' if transparent else '#000000'
    html = (f'<!doctype html><html><head><meta charset="utf-8"></head>'
            f'<body style="margin:0;padding:0;width:{size}px;height:{size}px;overflow:hidden;background:{bg}">'
            f'<img src="data:image/svg+xml;base64,{b64}" width="{size}" height="{size}" '
            f'style="display:block;width:{size}px;height:{size}px;margin:0;padding:0;border:0"></body></html>')
    with tempfile.NamedTemporaryFile('w', suffix='.html', delete=False, encoding='utf-8') as f:
        f.write(html)
        tmp_html = f.name
    try:
        cmd = [
            chrome, '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
            '--force-device-scale-factor=1', f'--window-size={size},{size}',
            f'--screenshot={out}', f'file://{tmp_html}',
        ]
        if transparent:
            cmd.insert(3, '--default-background-color=00000000')
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
    finally:
        os.unlink(tmp_html)
    if not out.exists():
        raise RuntimeError(f'Chrome 未生成图片: {out}')
    w, h = struct.unpack('>II', out.read_bytes()[16:24])
    if (w, h) != (size, size):
        raise RuntimeError(f'渲染尺寸异常 {out}: {(w, h)} != {size}')


def wrap_svg(inner: str, defs: str) -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">{defs}{inner}</svg>'


def extract_defs(svg: str) -> str:
    m = re.search(r'<defs>(.*?)</defs>', svg, re.S)
    return f'<defs>{m.group(1)}</defs>' if m else ''


def make_squircle_master(svg: str, rx: int = 228) -> str:
    defs = extract_defs(svg)
    body = re.sub(r'<defs>.*?</defs>', '', svg, flags=re.S).replace('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">', '').replace('</svg>', '').strip()
    body = re.sub(r'<rect width="1024" height="1024"[^>]*/>', '', body, count=1)
    # squircle 裁剪内完整保留原背景渐变（避免去掉背景后露出透明底），重绘背景在裁剪内
    bg_rect = re.search(r'<rect width="1024" height="1024" fill="url\(#bg\d+\)"/>', svg)
    bg_part = bg_rect.group(0) if bg_rect else ''
    clip = '<clipPath id="iconSquircle"><rect x="0" y="0" width="1024" height="1024" rx="%d" ry="%d"/></clipPath>' % (rx, rx)
    inner = f'<g clip-path="url(#iconSquircle)">{bg_part}{body}</g>'
    return wrap_svg(inner, defs.replace('</defs>', clip + '</defs>') if defs else f'<defs>{clip}</defs>')


def make_round_master(svg: str) -> str:
    defs = extract_defs(svg)
    body = re.sub(r'<defs>.*?</defs>', '', svg, flags=re.S).replace('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">', '').replace('</svg>', '').strip()
    body = re.sub(r'<rect width="1024" height="1024"[^>]*/>', '', body, count=1)
    bg_rect = re.search(r'<rect width="1024" height="1024" fill="url\(#bg\d+\)"/>', svg)
    bg_part = bg_rect.group(0) if bg_rect else ''
    clip = '<clipPath id="iconCircleClip"><circle cx="512" cy="512" r="512"/></clipPath>'
    inner = f'<g clip-path="url(#iconCircleClip)">{bg_part}{body}</g>'
    return wrap_svg(inner, defs.replace('</defs>', clip + '</defs>') if defs else f'<defs>{clip}</defs>')


def make_fg_svg(svg: str, scale: float) -> str:
    """提取前景符号并缩放到中心安全区（外径 <= 64dp / 108dp，不被圆形蒙版裁切）。"""
    defs = extract_defs(svg)
    body = re.sub(r'<defs>.*?</defs>', '', svg, flags=re.S).replace('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">', '').replace('</svg>', '').strip()
    # 去掉满幅背景矩形与大范围环境光晕（保留符号自身的渐变与投影）
    body = re.sub(r'<rect width="1024" height="1024"[^>]*/>', '', body)
    body = re.sub(r'<ellipse cx="512" cy="500"[^>]*/>', '', body)
    body = re.sub(r'<circle cx="512" cy="512" r="4[36]\d" fill="url\(#(?:aura2|glow4)\)"/>', '', body)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    t = round(512 * (1 - scale), 3)
    inner = f'<g transform="translate({t} {t}) scale({scale})">{body}</g>'
    return wrap_svg(inner, defs)


def apply_android(chrome: str, master: str, fg_svg: str, spec: dict) -> None:
    res = ROOT / 'native-android/app/src/main/res'
    # 背景渐变 drawable
    c1, c2, c3 = spec['bg']
    bg_xml = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n'
        f'  <gradient android:type="linear" android:angle="135" android:startColor="{c1}" android:centerColor="{c2}" android:endColor="{c3}" />\n'
        '</shape>\n'
    )
    (res / 'drawable/ic_launcher_bg.xml').write_text(bg_xml, encoding='utf-8')
    anydpi = res / 'mipmap-anydpi-v26'
    anydpi.mkdir(parents=True, exist_ok=True)
    (anydpi / 'ic_launcher.xml').write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '  <background android:drawable="@drawable/ic_launcher_bg" />\n'
        '  <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        '</adaptive-icon>\n',
        encoding='utf-8',
    )
    for name, legacy_px, fg_px in ANDROID_DENSITIES:
        d = res / f'mipmap-{name}'
        d.mkdir(parents=True, exist_ok=True)
        render_svg(chrome, make_squircle_master(master, 228), d / 'ic_launcher.png', legacy_px, transparent=True)
        render_svg(chrome, make_round_master(master), d / 'ic_launcher_round.png', legacy_px, transparent=True)
        render_svg(chrome, fg_svg, d / 'ic_launcher_foreground.png', fg_px, transparent=True)
    # 移除旧 drawable/ic_launcher.xml（已迁移到 mipmap）
    old = res / 'drawable/ic_launcher.xml'
    if old.exists():
        old.unlink()
    # Manifest 指向 mipmap 并补 roundIcon
    mp = ROOT / 'native-android/app/src/main/AndroidManifest.xml'
    m = mp.read_text(encoding='utf-8')
    m = m.replace('android:icon="@drawable/ic_launcher"', 'android:icon="@mipmap/ic_launcher"')
    if 'android:roundIcon' not in m:
        m = m.replace('android:icon="@mipmap/ic_launcher"', 'android:icon="@mipmap/ic_launcher"\n        android:roundIcon="@mipmap/ic_launcher_round"')
    mp.write_text(m, encoding='utf-8')


def apply_ios(chrome: str, master: str) -> None:
    iconset = ROOT / 'native-ios/AgentHub/Assets.xcassets/AppIcon.appiconset'
    iconset.mkdir(parents=True, exist_ok=True)
    images = []
    used_px = {}
    for idiom, size, scale, px in IOS_ICONS:
        fname = f'AppIcon-{px}.png'
        # 同像素尺寸复用文件（如 40px 多槽位），减少冗余
        if px not in used_px:
            render_svg(chrome, master, iconset / fname, px, transparent=False)
            used_px[px] = fname
        else:
            fname = used_px[px]
        images.append({'idiom': idiom, 'size': size, 'scale': scale, 'filename': fname})
    (iconset / 'Contents.json').write_text(json.dumps({'images': images, 'info': {'version': 1, 'author': 'xcode'}}, indent=2) + '\n', encoding='utf-8')
    ac_root = iconset.parent / 'Contents.json'
    ac_root.write_text(json.dumps({'info': {'version': 1, 'author': 'xcode'}}, indent=2) + '\n', encoding='utf-8')

    # 配置 project.pbxproj
    pp = ROOT / 'native-ios/AgentHub.xcodeproj/project.pbxproj'
    p = pp.read_text(encoding='utf-8')
    if 'Assets.xcassets' not in p:
        bf_id = 'AA0000000000000000000110'
        fr_id = 'AA0000000000000000000210'
        p = p.replace('/* End PBXBuildFile section */', f'\t\t{bf_id} /* Assets.xcassets in Resources */ = {{isa = PBXBuildFile; fileRef = {fr_id} /* Assets.xcassets */; }};\n/* End PBXBuildFile section */')
        p = p.replace('/* End PBXFileReference section */', f'\t\t{fr_id} /* Assets.xcassets */ = {{isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; }};\n/* End PBXFileReference section */')
        p = p.replace('\t\t\t\tAA0000000000000000000208 /* Info.plist */,', '\t\t\t\tAA0000000000000000000210 /* Assets.xcassets */,\n\t\t\t\tAA0000000000000000000208 /* Info.plist */,')
        p = p.replace('AA0000000000000000000403 /* Resources */ = {\n\t\t\tisa = PBXResourcesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t);',
                      'AA0000000000000000000403 /* Resources */ = {\n\t\t\tisa = PBXResourcesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t\tAA0000000000000000000110 /* Assets.xcassets in Resources */,\n\t\t\t);')
        p = p.replace('\t\t\t\tGENERATE_INFOPLIST_FILE = NO;', '\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n\t\t\t\tGENERATE_INFOPLIST_FILE = NO;')
    p = p.replace('MARKETING_VERSION = 1.0.0;', 'MARKETING_VERSION = 1.1.0;')
    p = p.replace('CURRENT_PROJECT_VERSION = 200;', 'CURRENT_PROJECT_VERSION = 201;')
    pp.write_text(p, encoding='utf-8')

    plist = ROOT / 'native-ios/AgentHub/Info.plist'
    s = plist.read_text(encoding='utf-8')
    s = s.replace('<string>1.0.0</string>', '<string>1.1.0</string>').replace('<string>200</string>', '<string>201</string>')
    plist.write_text(s, encoding='utf-8')


def apply_portal(chrome: str, master: str) -> None:
    render_svg(chrome, make_squircle_master(master, 228), ROOT / 'portal/public/assets/icon.png', 256, transparent=True)



AGENT_LOGOS = [
    ('codex', 'LogoCodex', 'agent_logo_codex.png'),
    ('doubao', 'LogoDoubao', 'agent_logo_doubao.png'),
    ('workbuddy', 'LogoWorkbuddy', 'agent_logo_workbuddy.png'),
    ('ruyi', 'LogoRuyi', 'agent_logo_ruyi.png'),
]


def apply_ios_logos() -> None:
    src_dir = ROOT / 'native-android/app/src/main/res/drawable-nodpi'
    ac = ROOT / 'native-ios/AgentHub/Assets.xcassets'
    for _, imageset, fname in AGENT_LOGOS:
        d = ac / f'{imageset}.imageset'
        d.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_dir / fname, d / fname)
        (d / 'Contents.json').write_text(json.dumps({
            'images': [{'idiom': 'universal', 'filename': fname, 'scale': '1x'}],
            'info': {'version': 1, 'author': 'xcode'},
        }, indent=2) + '\n', encoding='utf-8')


def apply_app_logo_and_h5_assets(chrome: str, master: str) -> None:
    # iOS 配对页品牌图标 imageset（512 RGBA 圆角）
    logo_set = ROOT / 'native-ios/AgentHub/Assets.xcassets/AppLogo.imageset'
    logo_set.mkdir(parents=True, exist_ok=True)
    render_svg(chrome, make_squircle_master(master, 228), logo_set / 'AppLogo.png', 512, transparent=True)
    (logo_set / 'Contents.json').write_text(json.dumps({
        'images': [{'idiom': 'universal', 'filename': 'AppLogo.png', 'scale': '1x'}],
        'info': {'version': 1, 'author': 'xcode'},
    }, indent=2) + '\n', encoding='utf-8')

    # H5 / Capacitor / Relay 共用的 base64 Logo 模块（96px 高清内联，不依赖额外静态路径与 RPC 白名单）
    import base64
    src_dir = ROOT / 'native-android/app/src/main/res/drawable-nodpi'
    out_lines = ['// 由 scripts/apply_brand_icon.py 自动生成，请勿手改', 'export const BRAND_LOGO = ' + json.dumps('data:image/png;base64,' + base64.b64encode((logo_set / 'AppLogo.png').read_bytes()).decode()), 'export const AGENT_LOGOS = {']
    for key, _, fname in AGENT_LOGOS:
        png_bytes = (src_dir / fname).read_bytes()
        # 小尺寸内嵌（原图 256px 直接内联 base64，无需缩放，总量约 180KB，gzip 后更小）
        uri = 'data:image/png;base64,' + base64.b64encode(png_bytes).decode()
        out_lines.append(f'  {json.dumps(key)}: {json.dumps(uri)},')
    out_lines.append('};')
    out_lines.append('export function agentLogoDataUrl(type) {')
    out_lines.append("  const k = String(type || '').toLowerCase();")
    out_lines.append("  const key = (k === 'dsh') ? 'ruyi' : k;")
    out_lines.append('  return AGENT_LOGOS[key] || "";')
    out_lines.append('}')
    (ROOT / 'desktop/mobile/brand-assets.mjs').write_text('\n'.join(out_lines) + '\n', encoding='utf-8')


def main() -> None:
    key = (sys.argv[1] if len(sys.argv) > 1 else 'd1').lower()
    if key not in VARIANTS:
        raise SystemExit(f'未知图标方案 {key}，可选: {", ".join(VARIANTS)}')
    spec = VARIANTS[key]
    master_path = BRAND_DIR / spec['file']
    master = master_path.read_text(encoding='utf-8')
    fg_svg = make_fg_svg(master, spec['fg_scale'])
    (BRAND_DIR / f'{key}-foreground.svg').write_text(fg_svg, encoding='utf-8')
    (BRAND_DIR / 'selected.txt').write_text(key + '\n', encoding='utf-8')
    chrome = find_chrome()
    render_svg(chrome, make_squircle_master(master, 228), ROOT / 'build/icon.png', 1024, transparent=True)
    apply_android(chrome, master, fg_svg, spec)
    apply_ios(chrome, master)
    apply_portal(chrome, master)
    apply_ios_logos()
    apply_app_logo_and_h5_assets(chrome, master)
    print(f'已应用品牌图标 {key.upper()}（{spec["name"]}）到 PC / Android / iOS / Portal')


if __name__ == '__main__':
    main()
