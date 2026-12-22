import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { ROOT } from './browser.mjs';

export function safe(name, limit = 48) {
  const clean = name.normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '_').trim();
  const base = Array.from(clean).slice(0, limit).join('').replace(/[. ]+$/g, '') || '未命名';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base) ? '_' + base : base;
}

export function folders(opts, course, job) {
  const root = path.resolve(opts.out || process.env.OUT_ROOT || path.join(ROOT, '题库'));
  const courseDir = path.join(root, course.id + '_' + safe(course.name, 32));
  if (!job) return { courseDir };
  const dir = path.join(courseDir, job.id + '_' + safe(job.name));
  return { courseDir, dir, md: path.join(dir, '题目.md'), files: path.join(dir, '已提交文件') };
}

// 写完再替换，网络中断或磁盘空间不足时保留原文件。
export function write(file, data, mode = 0o644) {
  const tmp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, data, { mode, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function filename(header) {
  if (!/^\s*attachment\b/i.test(header || '')) throw new Error('平台没有返回附件，可能需要重新登录。');
  const encoded = header.match(/filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i);
  const plain = header.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  let name = (encoded?.[1] || plain?.[1] || plain?.[2] || '提交文件.bin').trim();
  try { name = decodeURIComponent(name); } catch { /* 文件名本身包含百分号 */ }
  name = safe(name.split(/[\\/]/).pop(), 80);
  const ext = path.extname(name).slice(0, 12);
  return safe(path.parse(name).name, 42) + ext;
}

export function usable(file) {
  const info = fs.statSync(file, { throwIfNoEntry: false });
  return info?.isFile() && info.size > 0;
}

// 仅向当前平台的下载地址发送匹配的 Cookie，不跟随重定向，不解压或执行附件。
export async function download(page, file, target, force) {
  const url = new URL(file.url);
  if (url.origin !== new URL(page.url()).origin || url.pathname !== '/downloadFile' || url.username || url.password) {
    throw new Error('下载地址不属于当前平台。');
  }
  const stamp = file.date.replace(/\D/g, '');
  const prefix = file.num.padStart(2, '0') + (stamp ? '_' + stamp : '');
  const dir = path.join(target, prefix);
  if (stamp && !force && fs.existsSync(dir)) {
    const saved = fs.readdirSync(dir).filter(name => !name.endsWith('.part') && usable(path.join(dir, name)));
    if (saved.length === 1) return { dest: path.join(dir, saved[0]), skipped: true };
  }
  const cookies = await page.cookies(url.href);
  const response = await fetch(url, {
    headers: { Cookie: cookies.map(c => c.name + '=' + c.value).join('; '), Referer: page.url() },
    redirect: 'manual', signal: AbortSignal.timeout(180000),
  });
  try {
    if (response.status !== 200 || !response.body || /text\/html/i.test(response.headers.get('content-type'))) {
      throw new Error(`平台未返回提交文件（HTTP ${response.status}）。请检查登录状态。`);
    }
    const name = filename(response.headers.get('content-disposition'));
    const dest = path.join(dir, name);
    const expected = !response.headers.get('content-encoding') && Number(response.headers.get('content-length'));
    if (!force && usable(dest) && (!expected || fs.statSync(dest).size === expected)) return { dest, skipped: true };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, '.' + randomUUID() + '.part');
    try {
      await pipeline(response.body, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      const length = fs.statSync(tmp).size;
      if (!length || (expected && length !== expected)) throw new Error('文件未下载完整，请重试。');
      fs.renameSync(tmp, dest);
      return { dest, skipped: false };
    } finally { fs.rmSync(tmp, { force: true }); }
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}

const escape = text => text.replace(/([\\[\]])/g, '\\$1').replace(/[\r\n]/g, ' ');
const relative = (dir, file) => path.relative(dir, file).split(path.sep).join('/')
  .replace(/[ %#()\[\]&]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function saveQuestions(paths, job, course, items, images) {
  const lines = ['# ' + job.name, '', `${course.name} · 作业 ${job.id} · 共 ${items.length} 道题`, '', '[返回课程目录](../目录.md)', ''];
  const groups = Map.groupBy(items, item => item.type);
  for (const [type, group] of groups) {
    lines.push('## ' + type, '');
    group.forEach((q, i) => {
      lines.push(`### ${i + 1}. ${q.title}`, '', q.stem, '');
      if (q.options.length) lines.push(...q.options.map(o => '- ' + o), '');
      if (q.code) {
        const fence = '`'.repeat(Math.max(3, ...[...q.code.matchAll(/`+/g)].map(m => m[0].length + 1)));
        lines.push('**代码模板**', '', fence, q.code, fence, '');
      }
      if (q.answers.length) lines.push('<details><summary>查看已填答案</summary>', '', ...q.answers, '', '</details>', '');
    });
  }
  let body = lines.join('\n');
  let saved = 0;
  const extensions = new Map(Object.entries({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif' }));
  for (const [url, { type, bytes }] of images || []) {
    const ext = extensions.get(type);
    if (!ext || !bytes?.length) continue;
    const rel = '图片/' + (++saved) + '.' + ext;
    write(path.join(paths.dir, rel), bytes);
    body = body.replaceAll('](' + url + ')', '](' + rel + ')');
  }
  write(paths.md, body);
  return (images?.size || 0) - saved;
}

export function indexCourse(opts, course, jobs) {
  const { courseDir } = folders(opts, course);
  const lines = [];
  let saved = 0, attachments = 0;
  for (const job of jobs) {
    const { md, files } = folders(opts, course, job);
    lines.push(`## ${job.name}（${job.id}）`, '');
    const links = [];
    if (usable(md)) {
      saved++;
      links.push(`[查看题目](${relative(courseDir, md)})`);
    }
    if (fs.existsSync(files)) {
      const entries = fs.readdirSync(files, { recursive: true, withFileTypes: true });
      for (const entry of entries.filter(e => e.isFile() && !e.name.endsWith('.part')).sort((a,b) => a.parentPath.localeCompare(b.parentPath))) {
        if (!/^\d+(?:_\d{14})?$/.test(path.basename(entry.parentPath))) continue;
        attachments++;
        const full = path.join(entry.parentPath, entry.name);
        const [n, date] = path.basename(entry.parentPath).split('_');
        const time = date ? date.replace(/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/, ' · $1-$2-$3 $4:$5:$6') : '';
        links.push(`第 ${Number(n)} 题${time} · [${escape(entry.name)}](${relative(courseDir, full)})`);
      }
    }
    lines.push(...(links.length ? links.map(l => '- ' + l) : ['尚未保存到本地']), '');
  }
  const file = path.join(courseDir, '目录.md');
  const head = ['# ' + course.name, '', `课程号 ${course.id} · 已保存 ${saved}/${jobs.length} 份题目 · ${attachments} 个提交文件`, ''];
  write(file, [...head, ...lines].join('\n'));
  return file;
}
