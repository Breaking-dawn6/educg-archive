import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';

export const HELP = `希冀作业导出  ·  题目与已提交的作业文件

直接运行 node scrape.mjs，按提示选课程和作业。也可以直接输入命令：

  node scrape.mjs --check             检查浏览器，不连接学校平台
  node scrape.mjs --login             在浏览器中登录或刷新登录状态
  node scrape.mjs --list              查看课程号和作业号
  node scrape.mjs --course 1001      导出这门课的全部作业
  node scrape.mjs 2001 2002         按作业号导出，也可粘贴带引号的作业网址
  node scrape.mjs --all               导出所有课程，也可写 -all

单个数字优先匹配课程号。只想按作业号查找时，用 --assign 2001。
可用 --course 1001 2001 指定一门课下的作业，或 --list --course 1001 查看列表。

  node scrape.mjs 1001 --submissions  保存全课题目和提交文件
  node scrape.mjs 2001 --files-only   仅下载一份作业的已提交文件

默认位置为项目内的 题库/课程/作业/。每次作业单独存放。

  --submissions       同时下载平台显示的已提交文件
  --files-only        只下载已提交文件，不导出题目
  --out "复习资料"    指定保存位置，路径中有空格时请加引号
  --force             重新导出已有文件（默认跳过已有文件）
  --no-images         保留题目中的图片网址，不下载图片
  --origin 网址       指定学校平台首页
  --browser 路径      指定 Edge、Chrome 或 Chromium 可执行文件
  --show              显示浏览器窗口
  -h, --help          查看帮助`;

const number = /^[1-9]\d*$/;
export function platformURL(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  throw new Error('请输入完整的平台网址，例如 https://course.educg.net。');
}

export function parse(argv, env = process.env) {
  const options = {};
  for (const name of ['all', 'check', 'list', 'login', 'show', 'force', 'no-images', 'submissions', 'files-only']) options[name] = { type: 'boolean' };
  for (const name of ['browser', 'origin', 'course', 'out', 'assign']) options[name] = { type: 'string' };
  options.help = { type: 'boolean', short: 'h' };
  const args = argv.map(a => a === '-all' ? '--all' : a);
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, tokens: true });
  } catch (err) {
    const flag = err.message.match(/['"](-[^'"]+)['"]/)?.[1]?.split(' ')[0] || '';
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new Error(`无法识别参数 ${flag}。运行 node scrape.mjs --help 查看可用命令。`);
    if (flag === '--course') throw new Error('请在 --course 后输入课程号，例如 node scrape.mjs --course 1001。');
    throw new Error(`请在 ${flag} 后填写参数值。运行 node scrape.mjs --help 查看示例。`);
  }
  const { values: v, positionals: input, tokens } = parsed;
  if (v.help) return { action: 'help' };
  for (const key of ['browser', 'origin', 'course', 'out', 'assign']) {
    if (tokens.filter(t => t.name === key).length > 1) throw new Error(`--${key} 只能填写一次。多个作业号请用空格隔开。`);
    if (v[key] !== undefined && !v[key].trim()) throw new Error(`请填写 --${key} 的值。`);
  }
  if (v.course && !number.test(v.course)) throw new Error('课程号应为正整数，例如 --course 1001。');
  if (v.assign && !number.test(v.assign)) throw new Error('作业号应为正整数，例如 --assign 2001。');
  const modes = ['check', 'login', 'list', 'all'].filter(k => v[k]);
  if (v['files-only'] && v.submissions) throw new Error('仅下载文件用 --files-only，同时导出题目用 --submissions。请选择其中一个。');
  if (['check', 'login', 'list'].some(k => v[k]) && (v['files-only'] || v.submissions || v.force)) {
    throw new Error('请把下载或更新选项和作业号、课程号或 --all 一起使用。');
  }
  if (modes.length > 1 || (modes.length && (input.length || v.assign)) ||
      (v.course && (v.check || v.login))) {
    throw new Error('请一次选择一种操作。例如 --list 查看列表，或 --course 1001 2001 导出指定作业。');
  }
  if (!modes.length && !v.course && !v.assign && !input.length) {
    if (env.ALL === '1') v.all = true;
    else if (env.ASSIGN) input.push(env.ASSIGN);
  }
  let origin = v.origin || env.ORIGIN;
  if (origin) origin = platformURL(origin).origin;
  const requests = [];
  for (const item of [...(v.assign ? [v.assign] : []), ...input]) {
    let id = item, course = v.course;
    if (/^https?:/i.test(item)) {
      const url = platformURL(item);
      if (origin && origin !== url.origin) throw new Error('作业链接和指定的平台不同。请分开运行。');
      origin = url.origin;
      id = url.searchParams.get('assignID');
      const cid = url.searchParams.get('courseID');
      if (cid && (!number.test(cid) || (course && course !== cid))) throw new Error('请核对链接中的课程号和 --course 的值。');
      course = cid || course;
    }
    if (!number.test(id)) throw new Error('请输入数字作业号或含 assignID 的完整链接。用 --list 查看可选作业。');
    if (!requests.some(r => r.id === id && r.course === course)) requests.push({ id, course });
  }
  const action = modes[0] || (v.all ? 'all' : requests.length ? 'export' : v.course ? 'all' : 'menu');
  return {
    files: !!(v.submissions || v['files-only']), questions: !v['files-only'],
    action, origin, course: v.course, requests,
    auto: !v.assign && !v.course && input.length === 1 && number.test(input[0]),
    browser: v.browser, out: v.out, force: !!v.force, images: !v['no-images'] && env.SAVE_IMAGES !== '0',
    show: !!v.show || env.HEADLESS === '0',
  };
}

export function chooseTarget(opts, courses) {
  if (opts.auto && courses.some(c => c.id === opts.requests[0].id)) {
    return { ...opts, action: 'all', course: opts.requests[0].id };
  }
  return opts;
}

export function selection(text, items, multiple) {
  if (/^a$/i.test(text)) return items;
  const values = text.trim().split(/[\s,，]+/);
  if (!multiple && values.length > 1) return [];
  const result = values.map(x => number.test(x) && (items[Number(x) - 1] || items.find(i => i.id === x)));
  return result.every(Boolean) ? [...new Set(result)] : [];
}

export function showList(items, label) {
  items.forEach((item, i) => console.log(`  ${i + 1}. ${item.name} · ${label}号 ${item.id}`));
}

export class Cancelled extends Error {}

export async function ask(text) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort());
  rl.on('close', () => abort.abort());
  try {
    const value = (await rl.question(text, { signal: abort.signal })).trim();
    if (/^q$/i.test(value)) throw new Cancelled();
    return value;
  } catch (err) {
    if (err.name === 'AbortError') throw new Cancelled();
    throw err;
  } finally { rl.close(); }
}

export async function pickContent() {
  console.log('\n要保存哪些内容？\n  1. 题目和配图（Markdown）\n  2. 题目、配图和已提交的作业文件\n  3. 只下载已提交的作业文件');
  while (true) {
    const choice = (await ask('按回车选 1，或输入 2、3，Q 退出 > ')) || '1';
    if (['1', '2', '3'].includes(choice)) return { questions: choice !== '3', files: choice !== '1' };
    console.log('请输入 1、2 或 3。');
  }
}

export async function menu(courses, list) {
  while (true) {
    console.log('\n请选择要导出的课程');
    showList(courses, '课程');
    const input = await ask('输入序号或课程号，A 导出全部课程，Q 退出 > ');
    if (/^a$/i.test(input)) return { courses };
    const [course] = selection(input, courses, false);
    if (!course) { console.log('没找到这门课，请按上面的列表重新选择。'); continue; }
    const jobs = await list(course);
    if (!jobs.length) { console.log('这门课暂时没有可见作业。试试其他课程，或输入 Q 退出。'); continue; }
    console.log(`\n${course.name} · ${jobs.length} 份作业`);
    showList(jobs, '作业');
    while (true) {
      const answer = await ask('输入序号或作业号（可用空格多选），A 全选，B 返回，Q 退出 > ');
      if (/^b$/i.test(answer)) break;
      const selected = selection(answer, jobs, true);
      if (selected.length) return { courses: [course], selected };
      console.log('有选项不在列表里。请核对序号或作业号。');
    }
  }
}
