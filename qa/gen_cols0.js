/* 从 HTML 源码里抽出三个数据集的原始列定义，给 selfcheck 做"还原快照"用。
   为什么不在自查里现取：前面的断言会加列/删列，等用到时 w.WS 已经被改过了。
   这里在页面脚本执行前就把源码里的字面量抠出来，才是真的「原始」。 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const html = fs.readFileSync(path.resolve(__dirname, '..', '评测平台Demo.html'), 'utf8');
const vc = new VirtualConsole();
const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const w = dom.window;

/* WS 是 var，在文档脚本里声明。这里用一份最小桩把字面量求值出来：
   直接把 var WS = [...] 那段截出来执行，不触发别的逻辑 */
const m = html.match(/var WS = \[[\s\S]*?\n\];/);
if (!m) { console.error('没找到 var WS 定义'); process.exit(1); }
/* 那段里引用了 IMG_ROWS 等，给个空数组桩就够了 —— 我们要的是 cols，不是 rows */
w.eval('var IMG_ROWS=[],AGENT_ROWS=[],STRUCT_ROWS=[];');
w.eval(m[0]);
const COLS0 = JSON.stringify(w.WS.map(x => x.cols));
fs.writeFileSync(path.join(__dirname, 'cols0.json'), COLS0);
console.log('已写入 cols0.json：', w.WS.map(x => x.id + '(' + x.cols.length + '列)').join(' '));
