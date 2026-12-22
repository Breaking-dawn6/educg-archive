const TYPE_NAMES = {
  problemContent: '通用评测题',
  briefAnswerList: '简答题',
  programList: '编程题',
  programList_ce: '编程题',
  programFillGapList: '程序片段编程题',
  optionList: '选择题',
  clozeList: '完形填空',
  singleOptionList: '单选题',
  multiOptionList: '多选题',
  multipleOptionList: '多选题',
  judgeList: '判断题',
  blankSpaceList: '填空题',
  fillBlankList: '填空题',
  programSQLList: 'SQL编程题',
  programSQLList_ce: 'SQL编程题',
  programJavaList: 'Java编程题',
  programCList: 'C编程题',
  programCppList: 'C++编程题',
  programPythonList: 'Python编程题',
  imgUploadList: '图片上传题',
  imgUploadListD1: '图片上传题',
  shortAnswerList: '简答题'
};

// 仅解析作业页实际提供的链接。弹窗函数的第二个参数是相对地址。
export function questionLinks(anchors, pageURL, assignId) {
  const base = new URL(pageURL);
  const seen = new Map();
  for (const { href, title } of anchors) {
    const popup = href.match(/^(?:javascript:\s*)?openAILeftFrame\(\s*['"][^'"]*['"]\s*,\s*['"]([^'"]+)['"]/i);
    let url;
    try { url = new URL(popup?.[1] || href, base); } catch { continue; }
    if (url.origin !== base.origin || url.username || url.password) continue;
    const jsp = url.pathname.match(/^\/assignment\/([\w-]+)\.jsp$/)?.[1];
    const params = url.searchParams;
    const linked = params.get('assignID');
    if (linked && linked !== assignId) continue;
    let id;
    if (jsp === 'problemContent') {
      if (base.searchParams.get('assignID') !== assignId) continue;
      id = params.get('problemID');
    } else if (/list/i.test(jsp) && linked === assignId) {
      id = ['proNum', 'proID', 'problemID', 'pid'].map(k => params.get(k)).find(Boolean);
    }
    if (!id) continue;
    const key = jsp + '#' + id;
    if (!seen.has(key)) seen.set(key, { url: url.href, title, type: TYPE_NAMES[jsp] || jsp });
  }
  return [...seen.values()];
}

// 在每个题目 frame 内执行。先复制节点，避免改动原页面中的表单。
function readFrame() {
  const one = s => document.querySelector(s);
  const all = s => Array.from(document.querySelectorAll(s));
  const clean = s => (s || '').replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const images = [];
  function text(element, removeHeading = false) {
    if (!element) return '';
    const node = element.cloneNode(true);
    if (removeHeading) node.querySelector('h4')?.remove();
    node.querySelectorAll('script,style,button,.btn,.cgsavetip,select,textarea').forEach(el => el.remove());
    node.querySelectorAll('input').forEach(el => el.replaceWith(['text', 'search'].includes(el.type) ? '______' : ''));
    node.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
    node.querySelectorAll('img').forEach(el => {
      const alt = (el.alt || '图片').replace(/[\[\]\n]/g, ' ');
      if (!/^https?:/i.test(el.src)) { el.replaceWith(alt); return; }
      const url = el.src.replaceAll('(', '%28').replaceAll(')', '%29');
      images.push({ src: el.src, url });
      el.replaceWith(`\n![${alt}](${url})\n`);
    });
    node.querySelectorAll('th,td').forEach(el => el.append('\t'));
    node.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,pre,ol,ul,blockquote,section').forEach(el => el.append('\n'));
    return clean(node.textContent);
  }

  const content = one('.cgProblemContentClass') || one('[id^="tts"]');
  const description = one('#cgcode_description-content');
  const heading = one('h4.problemTitle') || one('#cgcode_description-content h4') || one('#cgcode_app h4') ||
    one('ol.breadcrumb .breadcrumb-item.active') || content?.previousElementSibling;
  const title = clean(heading?.innerText || heading?.textContent).replace(/^\d+\s*[.、:：)）]\s*/, '');
  let stem = text(content || description || one('#cgcontainerID form[id^="answerForm"]') || one('#cgcontainerID form'), !content && !!description);
  const lines = all('#cgsoucecode code');
  const code = lines.length ? lines.map(el => el.textContent).join('\n').trimEnd() : text(one('#cgsoucecode'));
  const inputs = all('input:is([type=radio],[type=checkbox])[name^="answer"]');
  let options = inputs.map(input => {
    const label = input.labels?.[0] || input.closest('.form-check')?.querySelector('.form-check-label') || input.parentElement;
    const value = text(label);
    return !value ? input.value : /^[A-H\d]+\s*[.、:：)）]/.test(value) ? value : input.value + '. ' + value;
  });
  if (!options.length) {
    const parts = stem.split('\n');
    const start = parts.findIndex(line => /^\s*A\s*[.、:：)）]/.test(line));
    const tail = start < 0 ? [] : parts.slice(start).map(s => s.trim()).filter(Boolean);
    if (tail.length >= 2 && tail.every((s, i) => s[0] === 'ABCDEFGH'[i] && /^[A-H]\s*[.、:：)）]/.test(s))) {
      options = tail;
      stem = parts.slice(0, start).join('\n').trim();
    }
  }
  const values = selector => all(selector).map(el => clean(el.value)).filter(Boolean);
  const answers = [
    inputs.filter(i => i.checked).map(i => i.value).join(', '),
    ...values('textarea[name^="answer"],textarea[id^="answerInput"],textarea#tinyContent,#cgcode_description-content textarea'),
    ...values('input:is([name^="answer"],[id^="answer"]):is([type=text],:not([type]))'),
  ].filter(Boolean);
  return { title, stem, code, options, answers, images };
}

export async function extract(page) {
  const frames = [];
  for (const frame of page.frames()) {
    try { frames.push(await frame.evaluate(readFrame)); }
    catch (err) { if (!frame.detached) throw err; }
  }
  function longest(key) {
    return frames.map(f => f[key]).sort((a, b) => b.length - a.length)[0];
  }
  const stem = longest('stem'), code = longest('code'), options = longest('options');
  if (!stem && !code && !options?.length) throw new Error('页面中没有可读取的题干、选项或代码。');
  const body = [stem, code, ...options].join('\n');
  return {
    title: frames.find(f => f.title && (f.stem || f.code || f.options.length))?.title,
    stem, code, options, answers: frames.flatMap(f => f.answers),
    images: frames.flatMap(f => f.images).filter(im => body.includes(im.url)),
  };
}
