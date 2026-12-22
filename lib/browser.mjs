import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));

export function candidates(platform, env) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const files = [env.EDGE_PATH, env.CHROME_PATH];
  const search = (env.PATH || env.Path || '').split(paths.delimiter)
    .map(p => p.trim().replace(/^"|"$/g, '')).filter(p => paths.isAbsolute(p));

  if (windows) {
    const drive = env.SystemDrive || 'C:';
    const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA,
      drive + '\\Program Files', drive + '\\Program Files (x86)'].filter(Boolean);
    for (const app of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe',
      'Chromium\\Application\\chrome.exe']) {
      for (const root of roots) files.push(paths.join(root, app));
    }
    for (const name of ['msedge.exe', 'chrome.exe', 'chromium.exe']) {
      for (const dir of search) files.push(paths.join(dir, name));
    }
  } else {
    const dirs = [...search, '/usr/local/bin', '/usr/bin', '/snap/bin', '/opt/google/chrome', '/opt/microsoft/msedge'];
    for (const name of ['microsoft-edge', 'microsoft-edge-stable', 'msedge', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      for (const dir of dirs) files.push(paths.join(dir, name));
    }
  }
  return [...new Set(files.filter(Boolean))];
}

export function findBrowser(custom) {
  const files = custom ? [path.resolve(custom)] : candidates(process.platform, process.env);
  const file = files.find(p => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch { return false; }
  });
  if (!file) throw new Error((custom ? `无法运行 ${custom}。` : '没有找到 Edge、Chrome 或 Chromium。') +
    '请安装浏览器，或用 --browser "浏览器可执行文件的完整路径" 指定它。');
  return file;
}

async function driver() {
  try { return (await import('puppeteer-core')).default; }
  catch (e) {
    if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e;
    throw new Error('缺少运行依赖。请在项目目录运行 npm ci，然后重试。');
  }
}

// 只关闭自己启动的浏览器。用户指定的调试实例只断开连接。
export async function withBrowser({ browser, show }, run, profile = path.join(ROOT, '.browser-profile')) {
  const puppeteer = await driver();
  const shared = show && process.env.CDP && !browser;
  let instance;
  if (shared) {
    try {
      instance = await puppeteer.connect({ browserURL: process.env.CDP, defaultViewport: null });
    } catch { throw new Error('无法连接 CDP 指定的浏览器。请检查地址，或取消 CDP 环境变量。'); }
  } else {
    const executablePath = findBrowser(browser);
    if (show && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      throw new Error('当前终端无法打开浏览器窗口。请在有桌面的 Linux 会话中登录。');
    }
    try {
      instance = await puppeteer.launch({
        executablePath, headless: !show, userDataDir: profile, defaultViewport: null,
        args: ['--no-first-run', '--no-default-browser-check'],
      });
    } catch (e) {
      if (/Singleton|already running|profile.*in use/i.test(e.message)) {
        throw new Error('导出工具的浏览器还在运行。请关闭上次打开的导出窗口，或等另一项导出结束后重试。');
      }
      throw new Error(`浏览器启动失败（${executablePath}）。请检查权限或用 --browser 指定其他浏览器。\n${e.message.split('\n')[0]}`);
    }
  }
  try {
    const page = await instance.newPage();
    try { return await run(page); }
    finally { await page.close().catch(() => {}); }
  } finally {
    if (shared) await instance.disconnect();
    else await instance.close().catch(() => {});
  }
}

export async function check(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cstlab-'));
  try {
    console.log(`系统 ${process.platform} · Node.js ${process.version}\n浏览器位置 ${findBrowser(opts.browser)}`);
    await withBrowser({ ...opts, show: false }, async page => {
      const url = 'https://example.invalid/';
      await page.setCookie({ name: 'test', value: 'ok', url });
      const cookies = await page.cookies(url);
      if (!cookies.some(c => c.name === 'test' && c.value === 'ok')) throw new Error('浏览器无法保存登录状态。请检查 Cookie 设置。');
      console.log(`检查通过。${await page.browser().version()} 可以启动并读写 Cookie。\n运行 node scrape.mjs 即可选择课程。`);
    }, dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}
