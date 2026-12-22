#!/usr/bin/env node
import { HELP, parse, chooseTarget, menu, pickContent, ask, Cancelled } from './lib/cli.mjs';
import { withBrowser, check } from './lib/browser.mjs';
import { settings, authenticate, Site, LoginNeeded } from './lib/site.mjs';
import { folders, usable, download, indexCourse, saveQuestions } from './lib/storage.mjs';

const interactive = process.stdin.isTTY && process.stdout.isTTY;

function reason(err) {
  if (err.code === 'ENOSPC') return '磁盘空间不足。请清理空间后再运行。';
  if (['EACCES', 'EPERM', 'EBUSY'].includes(err.code)) return '无法写入文件。请关闭占用文件的程序，检查目录权限或使用 --out 更换保存位置。';
  if (err.code === 'ENAMETOOLONG') return '文件路径过长。请用 --out 选择较短的保存路径。';
  if (/timeout|timed out/i.test(err.message)) return '等待平台响应超时。请检查网络，稍后重试。';
  if (/net::|fetch failed/i.test(err.message)) return '无法连接学校平台。请检查网址、校园网或 VPN。';
  if (/Target closed|Session closed|Connection closed/i.test(err.message)) return '浏览器窗口已关闭。重新运行即可继续。';
  return err.message.replace(/https?:\/\/\S+/g, '平台页面');
}

function failure(err, label, stats) {
  if (err instanceof LoginNeeded) throw err;
  stats.failed++;
  console.error(`  ${label}未完成。${reason(err)}`);
}

async function exportJob(site, opts, course, job, stats) {
  const paths = folders(opts, course, job);
  const questions = opts.questions && (opts.force || !usable(paths.md));
  if (opts.questions && !questions) {
    stats.skipped++;
    console.log('  题目已保存，跳过。');
  }
  if (!questions && !opts.files) return;
  const { links, files, unsubmitted } = await site.detail(course, job);
  // 切换到题目页前，先完成当前作业页上的下载。
  if (opts.files) {
    if (unsubmitted) console.log(`  有 ${unsubmitted} 道题还未提交源文件，已跳过下载。`);
    stats.unsubmitted += unsubmitted;
    if (!files.length && !unsubmitted) {
      console.log('  批阅栏没有提供已提交文件的下载链接。');
      stats.missing++;
    }
    for (const file of files) {
      try {
        const { dest, skipped } = await download(site.page, file, paths.files, opts.force);
        if (skipped) stats.skipped++;
        else stats.downloaded++;
        console.log(`  第 ${file.num} 题 · ${skipped ? '已有文件' : '已下载'} ${dest.split(/[\\/]/).pop()}`);
      } catch (err) { failure(err, `第 ${file.num} 题的附件`, stats); }
    }
  }
  if (!questions) return;
  if (!links.length) throw new Error('作业页没有可见的题目链接，请在平台确认是否能查看题目。');
  const items = [], images = opts.images ? new Map() : null;
  for (const [i, link] of links.entries()) {
    try {
      const item = await site.question(link, images);
      items.push(item);
      console.log(`  题目 ${i + 1}/${links.length}  ${item.title}`);
    } catch (err) { failure(err, `第 ${i + 1} 题`, stats); }
  }
  if (items.length !== links.length) {
    console.warn('  题目没有全部读取成功，未写入题目.md，避免覆盖完整版本。');
    return;
  }
  const remote = saveQuestions(paths, job, course, items, images);
  if (remote) console.warn(`  有 ${remote} 张图片未能离线保存，已保留原链接。`);
  stats.questions += items.length;
  stats.written++;
}

async function run(site, courses, input) {
  if (!courses.length) throw new Error('登录成功，但未发现可选课程。请确认当前账号已加入课程。');
  const opts = chooseTarget(input, courses);
  if (opts !== input) console.log(`已识别课程号 ${opts.course}，将导出这门课的全部作业。`);
  if (opts.course) courses = courses.filter(c => c.id === opts.course);
  if (!courses.length) throw new Error(`没有找到课程 ${opts.course}。请用 node scrape.mjs --list 查看课程号。`);
  let selected;
  if (opts.action === 'menu') {
    ({ courses, selected } = await menu(courses, c => site.list(c)));
    if (!opts.files) Object.assign(opts, await pickContent());
  }
  const pending = new Set(opts.action === 'export' ? opts.requests : []);
  const stats = { written: 0, questions: 0, downloaded: 0, skipped: 0, unsubmitted: 0, missing: 0, failed: 0 };
  let count = 0;
  for (const course of courses) {
    if (opts.action === 'export' && ![...pending].some(r => !r.course || r.course === course.id)) continue;
    let jobs;
    try { jobs = await site.list(course); }
    catch (err) { failure(err, course.name + ' 的作业列表', stats); continue; }
    console.log(`\n${course.name} · 课程号 ${course.id} · ${jobs.length} 份作业`);
    if (opts.action === 'list') {
      for (const job of jobs) console.log(`  ${job.id}  ${job.name}`);
      continue;
    }
    let todo = selected || jobs;
    if (opts.action === 'export') {
      todo = jobs.filter(job => {
        const matches = [...pending].filter(req => req.id === job.id && (!req.course || req.course === course.id));
        for (const req of matches) pending.delete(req);
        return matches.length;
      });
    }
    if (!todo.length) {
      if (!jobs.length) console.log('这门课暂无可见作业。');
      continue;
    }
    count += todo.length;
    for (const [i, job] of todo.entries()) {
      console.log(`[${i + 1}/${todo.length}] ${job.name}（${job.id}）`);
      try { await exportJob(site, opts, course, job, stats); }
      catch (err) { failure(err, '作业 ' + job.id, stats); }
    }
    console.log('课程目录  ' + indexCourse(opts, course, jobs));
  }
  for (const req of pending) {
    stats.failed++;
    console.error(`未在课程列表中找到作业 ${req.id}。运行 node scrape.mjs --list 核对编号。`);
  }
  if (opts.action === 'list') {
    console.log('\n用 --course 课程号 导出整门课，或直接输入作业号导出指定作业。');
  } else {
    const summary = [];
    if (stats.written) summary.push(`保存 ${stats.written} 份题目，共 ${stats.questions} 道题`);
    if (stats.downloaded) summary.push(`下载 ${stats.downloaded} 个提交文件`);
    if (stats.unsubmitted) summary.push(`${stats.unsubmitted} 道题未提交源文件`);
    if (stats.missing) summary.push(`${stats.missing} 份作业没有文件链接`);
    if (stats.skipped) summary.push(`跳过 ${stats.skipped} 个已有文件`);
    if (stats.failed) summary.push(`${stats.failed} 项未完成`);
    if (!summary.length) return console.log('暂时没有可导出的作业。请用 --list 查看课程列表。');
    if (!stats.written && !stats.downloaded && !stats.failed && !stats.missing && !stats.unsubmitted && stats.skipped) {
      return console.log(`\n这 ${count} 份作业都已保存，无需重复导出。需要更新时，在命令末尾加 --force。`);
    }
    console.log(`\n处理了 ${count} 份作业。${summary.join('，')}。`);
    if (stats.skipped) console.log('要更新已有文件，请在命令末尾加 --force。');
    if (stats.failed) console.log('解决上面的错误后重新运行即可，已保存的文件会保留。');
  }
  if (stats.failed) process.exitCode = 1;
}

async function main() {
  const opts = parse(process.argv.slice(2));
  if (opts.action === 'help') return console.log(HELP);
  if (opts.action === 'menu' && !interactive) {
    if (process.argv.length > 2) process.exitCode = 1;
    return console.log(HELP);
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('请安装 Node.js 22.12 或更高版本，然后在项目目录运行 npm ci。');
  if (opts.action === 'check') return check(opts);
  console.log('希冀作业导出');
  const config = await settings(opts, interactive);
  const login = opts.action === 'login';
  let show = login || opts.show;
  console.log(`正在检查 ${config.origin} 的登录状态…`);
  async function start() {
    return withBrowser({ ...opts, show }, async page => {
      const courses = await authenticate(page, config, show);
      if (login) return console.log('登录成功。运行 node scrape.mjs 即可选择课程和作业。');
      return run(new Site(page, config.origin), courses, opts);
    });
  }
  try { await start(); }
  catch (err) {
    if (!(err instanceof LoginNeeded) || show || !interactive) throw err;
    await ask('需要登录。按回车打开学校登录窗口，或输入 Q 退出 > ');
    show = true;
    await start();
  }
}

try { await main(); }
catch (err) {
  if (err instanceof Cancelled) console.log('\n已退出。');
  else { console.error('未能完成。' + reason(err)); process.exitCode = 1; }
}
