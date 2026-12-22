# 希冀作业归档

本工具把希冀平台上的作业按课程存到电脑里。每次作业一个文件夹。

以下是输出结构

```text
题库/
└── 1001_数据结构/
    ├── 目录.md
    ├── 2001_第一次作业：排序/
    │   ├── 题目.md
    │   ├── 图片/
    │   │   └── 1.png
    │   └── 已提交文件/
    │       └── 01_20250310193000/
    │           └── sort.zip
    └── 2002_第二次作业：查找/
        └── 题目.md
```

## 首次使用

需要 [Node.js](https://nodejs.org/) 22.12 或更高版本，以及本机安装的 Edge、Chrome 或 Chromium。首次登录要能打开浏览器窗口。

[下载源码](https://github.com/Breaking-dawn6/educg-archive/archive/refs/heads/main.zip)并解压，在能看到 `scrape.mjs` 的文件夹里打开终端，运行

```sh
npm install
node scrape.mjs
```

Windows 的 PowerShell 如果提示禁止运行脚本，用 `npm.cmd install` 安装依赖。以后双击 `启动.cmd` 就能打开菜单。Linux 下再次运行 `node scrape.mjs` 即可。

第一次启动时，粘贴你平时打开希冀的网址，在弹出的浏览器里完成学校认证。登录后终端会列出课程和作业。输入 `1 3` 选第一份和第三份，输入 `A` 全选。

```text
要保存哪些内容？
  1. 题目和配图（Markdown）
  2. 题目、配图和已提交的作业文件
  3. 只下载已提交的作业文件
按回车选 1，或输入 2、3，Q 退出 >
```

## 常规用法

用 `node scrape.mjs --list` 查编号。下面以课程 `1001`、作业 `2001` 和 `2002` 为例。

```sh
# 保存整门课的题目和自己交过的文件
node scrape.mjs --course 1001 --submissions

# 只导出两份作业的题目
node scrape.mjs 2001 2002

# 之前存过题目，这次只补下载源文件
node scrape.mjs 2001 --files-only

# 把所有课程的题目放到指定目录
node scrape.mjs --all --out "期末复习"
```

也可以直接粘贴作业页的网址。链接里有 `&` 时记得加引号。

```sh
node scrape.mjs "https://course.educg.net/assignment/index.jsp?courseID=1001&assignID=2001"
```

单独输入一个数字时，工具会先查课程号。如果恰好与作业号重复，用 `--assign 2001` 明确指定作业。其他选项见 `node scrape.mjs --help`。

## R&Q

**作业截止后还能下载吗？**

取决于平台还显示什么。只要作业列表里还能打开题目，就可以尝试导出。提交文件取自批阅栏里的“下载源文件”。如果学校只保留最近一次提交，工具也只能取到这一版。

**重新运行会覆盖旧文件吗？**

默认跳过已保存的题目。提交文件按题号和提交时间分目录，同名文件可以共存。想更新题目或重新下载文件，在命令末尾加 `--force`。课程目录每次都会重新生成，自己的笔记建议单独存放。

**浏览器打不开，或者登录过期了怎么办？**

运行 `node scrape.mjs --check` 检查浏览器。没找到时可用 `--browser "浏览器可执行文件的完整路径"` 指定位置。登录过期时运行 `node scrape.mjs --login`。

**哪些是隐私文件？**

`cookies.json` 和 `.browser-profile/` 保存登录状态，请留在本机。题目里可能带有自己填过的答案，提交文件里也可能有个人信息。分享前请检查内容，尤其是使用 `--out` 指定了其他目录时。

## 开发

登录和导出流程在 Linux 上实测过，Windows 未做真机验证。

项目由 [xm2284/cstlab-scraper](https://github.com/xm2284/cstlab-scraper) 的命令行脚本修改而来。感谢原作者整理希冀各类题目的页面结构。	
