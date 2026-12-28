#!/usr/bin/env node
/**
 * AgentHub 手机端 Android APK 构建脚本：
 * 1. 打包 mobile H5 产物到 desktop/generated/mobile-app（webDir）
 * 2. 执行 cap sync android 同步进原生工程
 * 3. 用 JDK 17–21 运行 ./gradlew assembleRelease（默认）或 assembleDebug（--debug）
 * 4. 复制签名后 APK 到 dist-android/AgentHub-<version>-android.apk
 *
 * 环境变量：ANDROID_HOME（macOS 未设时自动尝试 ~/Library/Android/sdk）、COMPERE_ANDROID_JAVA_HOME（可选指定 JDK）
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubEnv } from '../src/env-compat.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = hubEnv('AGENTHUB_ANDROID_VERSION') || pkg.version || '0.1.1';
const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
const versionCode = m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : 1;
const isDebug = process.argv.includes('--debug');

function javaMajor(home) {
  const res = spawnSync(join(home, 'bin', 'java'), ['-version'], { encoding: 'utf8' });
  const msg = `${res.stderr || ''}\n${res.stdout || ''}`;
  return Number(msg.match(/version "(\d+)/)?.[1] || 0);
}

function resolveJdkHome() {
  const candidates = [];
  if (hubEnv('COMPERE_ANDROID_JAVA_HOME')) candidates.push(hubEnv('COMPERE_ANDROID_JAVA_HOME'));
  const sdkmanDir = join(homedir(), '.sdkman', 'candidates', 'java');
  if (existsSync(sdkmanDir)) {
    for (const name of readdirSync(sdkmanDir).sort()) {
      if (/^21(\.|$)/.test(name) && name !== 'current') candidates.push(join(sdkmanDir, name));
    }
  }
  if (platform() === 'darwin') {
    try {
      candidates.push(execFileSync('/usr/libexec/java_home', ['-v', '21'], { encoding: 'utf8' }).trim());
    } catch {}
  }
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  for (const home of candidates.filter(Boolean)) {
    if (!existsSync(join(home, 'bin', 'java'))) continue;
    const major = javaMajor(home);
    if (major >= 17 && major <= 21) return home;
  }
  throw new Error('未找到 JDK 17–21，请安装 Temurin 21 或设置 COMPERE_ANDROID_JAVA_HOME');
}

function resolveAndroidSdk() {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library', 'Android', 'sdk')].filter(Boolean);
  for (const dir of candidates) if (existsSync(dir)) return dir;
  return process.env.ANDROID_HOME || '';
}

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

const env = { ...process.env };
const jdkHome = resolveJdkHome();
env.JAVA_HOME = jdkHome;
env.PATH = `${join(jdkHome, 'bin')}:${env.PATH || ''}`;
const sdkHome = resolveAndroidSdk();
if (sdkHome) {
  env.ANDROID_HOME = sdkHome;
  env.ANDROID_SDK_ROOT = sdkHome;
}

run(process.execPath, [join(root, 'scripts', 'build-mobile.mjs')], { cwd: root, env });
const capBin = join(root, 'node_modules', '.bin', platform() === 'win32' ? 'cap.cmd' : 'cap');
run(capBin, ['sync', 'android'], { cwd: root, env });

const gradlew = join(root, 'android', platform() === 'win32' ? 'gradlew.bat' : 'gradlew');
const task = isDebug ? 'assembleDebug' : 'assembleRelease';
run(gradlew, [task, `--no-daemon`, `-PahVersionName=${version}`, `-PahVersionCode=${versionCode}`], { cwd: join(root, 'android'), env });

const builtApk = join(root, 'android', 'app', 'build', 'outputs', 'apk', isDebug ? 'debug' : 'release', isDebug ? 'app-debug.apk' : 'app-release.apk');
const outDir = join(root, 'dist-android');
mkdirSync(outDir, { recursive: true });
const target = join(outDir, `AgentHub-${version}-android${isDebug ? '-debug' : ''}.apk`);
copyFileSync(builtApk, target);
console.log(`\nAPK 构建完成：${target}（versionName=${version}, versionCode=${versionCode}, JDK=${jdkHome}）`);
