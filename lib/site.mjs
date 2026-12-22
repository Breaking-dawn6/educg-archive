import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ROOT } from './browser.mjs';
import { ask, platformURL } from './cli.mjs';
import { questionLinks, extract } from './questions.mjs';
import { write } from './storage.mjs';

const configFile = path.join(ROOT, 'config.json');
const cookieFile = path.join(ROOT, 'cookies.json');
export class LoginNeeded extends Error {
  constructor() { super('登录已过期或尚未登录。请运行 node scrape.mjs --login，登录后重新执行刚才的命令。'); }
}

function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    if (file === cookieFile) { console.warn('无法读取保存的登录状态，将尝试使用浏览器会话。'); return fallback; }
    throw new Error('无法读取 config.json，请检查文件权限和 JSON 格式。');
  }
}

export async function settings(opts, interactive) {
  const config = read(configFile, {});
  const cookies = read(cookieFile, []);
  const saved = Array.isArray(cookies) ? cookies : [];
  const domain = saved[0]?.domain?.replace(/^\./, '');
  let address = opts.origin || config.origin || (domain && 'https://' + domain);
  if (!address && interactive) {
    address = await ask('初次使用，请粘贴学校希冀平台的网址（Q 退出） > ');
  }
  if (!address) throw new Error('还没有设置学校平台。请运行 node scrape.mjs --login --origin https://你的平台域名');
  const origin = platformURL(address).origin;
  const host = new URL(origin).hostname;
  const matching = saved.filter(c => c.domain === host || (c.domain?.startsWith('.') && (host.endsWith(c.domain) || c.domain === '.' + host)));
  return { origin, config, cookies: matching };
}

async function visit(page, url) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
  if (response?.status() === 401) throw new LoginNeeded();
  if (!response?.ok()) throw new Error(`平台返回 HTTP ${response?.status() || '未知状态'}，请检查网页能否正常打开。`);
  await page.waitForNetworkIdle({ idleTime: 300, timeout: 5000 }).catch(() => {});
}

async function signedIn(page, origin) {
  if (new URL(page.url()).origin !== origin) return false;
  return page.evaluate(() => !!document.querySelector('.dropdown-item-course[value],a[href*="assignID="]') ||
    /退出登录|切换课程/.test(document.body?.innerText || ''));
}

export async function authenticate(page, settings, visible) {
  const { origin, config, cookies } = settings;
  if (cookies.length) {
    try { await page.setCookie(...cookies); }
    catch { console.warn('上次的登录状态无法恢复，将检查浏览器中的登录信息。'); }
  }
  const home = origin + '/main.jsp';
  await visit(page, home).catch(e => { if (!(e instanceof LoginNeeded)) throw e; });
  if (!await signedIn(page, origin)) {
    if (!visible) throw new LoginNeeded();
    console.log('请在浏览器里完成学校登录。登录后会自动继续，无需回到终端按键。');
    // 保留登录页，避免轮询时打断统一认证。
    const login = await page.browser().newPage();
    try {
      await login.goto(origin, { waitUntil: 'domcontentloaded' });
      const start = Date.now();
      while (!await signedIn(page, origin)) {
        if (Date.now() - start >= 300000) throw new Error('等待登录已超过 5 分钟。请重新运行 node scrape.mjs --login。');
        await wait(3000);
        await visit(page, home).catch(e => { if (!(e instanceof LoginNeeded)) throw e; });
        if (login.isClosed() && !await signedIn(page, origin)) throw new Error('登录窗口已关闭。运行 node scrape.mjs --login 可以重新登录。');
      }
    } finally { await login.close().catch(() => {}); }
  }
  const current = await page.cookies(home, origin + '/assignment/index.jsp');
  if (current.length) write(cookieFile, JSON.stringify(current), 0o600);
  if (config.origin !== origin) write(configFile, JSON.stringify({ ...config, origin }, null, 2) + '\n');
  return page.evaluate(() => {
    const map = new Map();
    function add(id, el) {
      if (/^[1-9]\d*$/.test(id) && !map.has(id)) map.set(id, { id, name: el.textContent.trim() || '未命名课程' });
    }
    for (const el of document.querySelectorAll('.dropdown-item-course[value]')) add(el.getAttribute('value'), el);
    if (!map.size) for (const el of document.querySelectorAll('a[href*="courselist.jsp?"]')) add(new URL(el.href).searchParams.get('courseID'), el);
    return [...map.values()];
  });
}

export function assignmentURL(origin, course, id) {
  return origin + '/assignment/index.jsp?courseID=' + course.id + (id ? '&assignID=' + id : '');
}

// 平台的选课状态属于会话，同一时间只处理一门课。
export class Site {
  constructor(page, origin) {
    this.page = page;
    this.origin = origin;
    this.catalog = new Map();
  }

  async open(url) {
    await visit(this.page, url);
    const final = new URL(this.page.url());
    if (final.origin !== this.origin || /login|signin/i.test(final.pathname) ||
        await this.page.evaluate(() => !!document.querySelector('input[type=password]'))) throw new LoginNeeded();
  }

  async select(course) {
    if (this.current === course.id) return;
    await this.open(this.origin + '/courselist.jsp?courseID=' + course.id);
    this.current = course.id;
  }

  async list(course) {
    if (this.catalog.has(course.id)) return this.catalog.get(course.id);
    await this.select(course);
    await this.open(assignmentURL(this.origin, course));
    const list = await this.page.evaluate(cid => {
      const jobs = new Map();
      for (const a of document.querySelectorAll('a[href*="assignID="]')) {
        const u = new URL(a.href);
        if (u.origin !== location.origin || u.pathname !== '/assignment/index.jsp') continue;
        const id = u.searchParams.get('assignID');
        if ((u.searchParams.get('courseID') || cid) !== cid || !/^[1-9]\d*$/.test(id)) continue;
        if (!jobs.has(id)) jobs.set(id, { id, name: a.textContent.trim().replace(/\s+/g, ' ') || '作业 ' + id });
      }
      return [...jobs.values()].sort((a, b) => Number(a.id) - Number(b.id));
    }, course.id);
    this.catalog.set(course.id, list);
    return list;
  }

  async detail(course, job) {
    await this.select(course);
    await this.open(assignmentURL(this.origin, course, job.id));
    const url = new URL(this.page.url());
    if (url.searchParams.get('assignID') !== job.id || (url.searchParams.get('courseID') || course.id) !== course.id) {
      throw new Error('平台没有打开指定作业，请用 --list 核对课程和作业号。');
    }
    const data = await this.page.evaluate(() => {
      const anchors = [], files = [];
      const numbers = new Set();
      for (const a of document.querySelectorAll('a[href],a[onclick]')) {
        const title = a.textContent.trim().replace(/\s+/g, ' ');
        for (const href of [a.getAttribute('href'), a.getAttribute('onclick')]) {
          if (href) anchors.push({ title, href: href.trim() });
        }
        if (!/^下载(源文件|提交文件|已提交文件|提交的文件)$/.test(title)) continue;
        const cell = a.closest('td'), row = cell?.closest('tr');
        if (!row || !/提交时间|最后一次提交|最近提交/.test(cell.innerText)) continue;
        const link = new URL(a.href, location.href);
        if (link.origin !== location.origin || link.pathname !== '/downloadFile' || !link.searchParams.get('filename')) continue;
        if (files.some(f => f.url === link.href)) continue;
        const dates = cell.innerText.match(/\d{4}-\d\d-\d\d\s+\d\d:\d\d:\d\d/);

        let number = Number(row.cells[0].innerText.match(/^\s*(\d+)/)?.[1]) || files.length + 1;
        while (numbers.has(number)) number++;
        numbers.add(number);
        const num = String(number);
        files.push({ url: link.href, num, date: dates?.[0] || '' });
      }
      const unsubmitted = [...document.querySelectorAll('td')].filter(td => /还未提交源文件|尚未提交源文件/.test(td.innerText)).length;
      return { anchors, files, unsubmitted };
    });
    return { files: data.files, unsubmitted: data.unsubmitted, links: questionLinks(data.anchors, url, job.id) };
  }

  async question(link, images) {
    const responses = new Map();
    const capture = response => {
      if (response.ok() && response.request().resourceType() === 'image') responses.set(response.url(), response);
    };
    if (images) this.page.on('response', capture);
    try {
      await this.open(link.url);
      const item = await extract(this.page);
      if (images) {
        for (const { src, url } of item.images) {
          if (images.has(url)) continue;
          const response = responses.get(src);
          const type = response?.headers()['content-type']?.split(';')[0];
          const bytes = await response?.buffer().catch(() => null);
          images.set(url, { type, bytes });
        }
      }
      return { ...item, title: item.title || link.title || '未命名题目', type: link.type };
    } finally { this.page.off('response', capture); }
  }
}
