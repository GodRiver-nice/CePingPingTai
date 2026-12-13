/* 明细页断言的反向验证：逐条故意破坏实现，确认每一条都**真会报警**。
   node .qa/r16_reglist.js

   方法论（这个项目反复栽过的坑，逐条写在这里）：
   ① 破坏串**不能跨行**：文件是 CRLF，写 \n 会静默不匹配，
      源码没改，跑出来全绿，然后被读成"断言很稳"。
   ② 破坏**必须让行为真的变**：改了代码但行为不变（无效破坏），
      0 项红什么也说明不了 —— 这跟假绿是同一个病，只是方向相反。
   ③ 还原必须在 finally 里**无条件**执行，且用整文件写回，
      不能只做反向替换（替换可能匹配不上）。
   ④ 每条破坏完立刻跑一遍断言、落盘结果，再还原、再跑下一条。
   ⑤ 还原之后用 fs 读回来核实（不能只相信内存里的字符串）。

   用法：node .qa/r16_reglist.js          跑全部
         node .qa/r16_reglist.js 3 7 12   只跑第 3/7/12 条（分批，避免超时被杀） */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const CHECK = path.resolve(__dirname, 'check_reglist.js');
const ORIG = fs.readFileSync(FILE, 'utf8');

/* 每条：{ id, desc, from, to }
   from/to 都必须是**单行**内的精确片段。 */
const CASES = [
  { id: 1, desc: '分页：每页条数写死成 1000（等于不分页）',
    from: 'regPageSize:50,', to: 'regPageSize:1000,' },

  /* 这条破坏串 v46 改过一次：以前夹页逻辑在四个地方各写一遍
     （渲染 / 全选本页 / regSetPage / clampRegPage），破坏其中一份，
     另外三份照样兜住，所以永远是 0 项报警——**断言根本没被考验到**。
     现在夹取只剩 regCurPage 一份，破坏它才是真的破坏。 */
  { id: 2, desc: '分页：页码不夹上限（可以直接跳到不存在的页）',
    from: '  if (p > pages - 1) p = pages - 1;',
    to: '  if (false) p = pages - 1;' },

  { id: 3, desc: '搜索：搜索词不参与筛选（搜了等于没搜）',
    from: '  if (q){', to: '  if (false){' },

  { id: 4, desc: '空态：搜索无结果时说成"没有数据"而不是"被筛掉了"',
    from: '  } else if (!items.length){',
    to: '  } else if (false){' },

  { id: 5, desc: '维度筛选：不按维度过滤（下拉选了也全显示）',
    from: '  if (dim){', to: '  if (false){' },

  { id: 6, desc: '排序：排序比较函数整段不生效',
    from: '  if (cmp) items = items.slice().sort(cmp);',
    to: '  if (false) items = items.slice().sort(cmp);' },

  { id: 7, desc: '自然序：改回字符串序（C-10 会排到 C-2 前面）',
    from: '  var re = /(\\d+)|(\\D+)/g;',
    to: '  return String(a) < String(b) ? -1 : (String(a) > String(b) ? 1 : 0); var re = /(\\d+)|(\\D+)/g;' },

  { id: 8, desc: '勾选：勾了不写进 state（批量条不出现）',
    from: '  if (at >= 0) sel.splice(at, 1); else sel.push(k);',
    to: '  if (at >= 0) sel.splice(at, 1);' },

  { id: 9, desc: '全选：跨页全选（把看不见的条目也勾上）',
    from: "  var keys = pageItems.map(function(b){ return b.row + '@' + b.ws; });",
    to: "  var keys = items.map(function(b){ return b.row + '@' + b.ws; });" },

  { id: 10, desc: '批量移出：只改 state 不写 REG（刷新就回来了）',
    from: '          e.st = \'out\'; e.by = \'人工移出\'; e.at = nowStr(); done++;',
    to: '          done++;' },

  { id: 11, desc: '批量移出：移完不清勾选（残留会影响下次全选）',
    from: "  saveReg();\r\n  state.regListSel = [];",
    to: "  saveReg();" },

  /* v46 重构后夹页只剩 regCurPage 一份，破坏串跟着改。 */
  { id: 12, desc: '页码夹回：移出后不修正页码（停在空白页）',
    from: '  if (p > pages - 1) p = pages - 1;',
    to: '  if (false) p = pages - 1;' },

  /* 这两条 v46 改过。以前「按 runs 全部移出」在两处各写一遍
     （regBulkOut 的 items.forEach + regOutOne 的 runs.forEach），
     破坏其中一处，另一处照样把兄弟任务一起移出 → 0 项报警。
     现在只有 regOutRuns 一份实现，两个入口都调它，
     所以下面两条破坏**都会**真的改变行为（都打在那一个函数上）。 */
  { id: 13, desc: '场景移出：只移当前一个任务（别的任务会把它带回来）',
    from: '    var e = REG[regKey(ri, row)];',
    to: '    var e = REG[regKey(ri, row)]; if (ri !== runs[0]) return;' },

  { id: 14, desc: '单条移出：不遍历 runs（与批量结果不一致）',
    from: '  return (hit && hit.runs) || [fallbackRun];',
    to: '  return [fallbackRun];' },

  { id: 15, desc: '换作用域不清搜索词（新列表会莫名空白）',
    from: "  state.regListQ = ''; state.regListDim = ''; state.regListSort = 'row';\r\n  state.regListPage = 0; state.regListSel = [];\r\n  state.page = 'reglist';",
    to: "  state.regListDim = ''; state.regListSort = 'row';\r\n  state.regListPage = 0; state.regListSel = [];\r\n  state.page = 'reglist';" },

  { id: 16, desc: 'onclick 参数不转义单引号（行号带引号就点不动）',
    from: '  return "\'" + String(row).replace(/\\\\/g, \'\\\\\\\\\').replace(/\'/g, "\\\\\'") + "\'";',
    to: '  return "\'" + String(row) + "\'";' },

  { id: 17, desc: 'CSV：不加 UTF-8 BOM（Excel 打开中文乱码）',
    from: "  var text = '\\uFEFF' + lines.join('\\r\\n') + '\\r\\n';",
    to: "  var text = lines.join('\\r\\n') + '\\r\\n';" },

  { id: 18, desc: 'CSV：用 LF 不用 CRLF',
    from: "  var text = '\\uFEFF' + lines.join('\\r\\n') + '\\r\\n';",
    to: "  var text = '\\uFEFF' + lines.join('\\n') + '\\n';" },

  { id: 19, desc: 'CSV：不转义字段内的引号（列会冲错）',
    from: "  if (/[\",\\r\\n]/.test(s)) s = '\"' + s.replace(/\"/g, '\"\"') + '\"';",
    to: "  if (/[\",\\r\\n]/.test(s)) s = '\"' + s + '\"';" },

  { id: 20, desc: 'CSV 导出取全量而不是筛选后的结果',
    from: '  var items = regListItems();          /* 当前作用域 + 筛选 + 排序后的结果 */',
    to: '  var items = regScopeItems();' },

  { id: 21, desc: '作用域兜底：不检查任务是否存在（指向 999 就空着）',
    from: '    if (isNaN(ri) || !RUNS[ri]) state.regScope = \'task:0\';',
    to: '    if (false) state.regScope = \'task:0\';' },

  { id: 22, desc: '页头不写作用域名（两个入口进来长得一样）',
    from: "  +     '<span>明细 · ' + esc(regScopeName()) + '</span></h1>'",
    to: "  +     '<span>明细</span></h1>'" },

  /* 这条原先是 `+ rail()`，**是无效破坏**：
     rail() 内部 `if (at < 0) return ''`，而 railIdxOf('reglist') = -1，
     所以插进去的还是空串，页面 DOM 一模一样，0 项报警理所当然。
     「改了代码但行为没变」和「断言恒真」是同一个病的两个方向：
     前者说明破坏无效，后者说明断言无效，都不能当成结论。
     所以这里直接插一段一定能看见的进度条 DOM。 */
  { id: 23, desc: '明细页挂着进度条（它不该在四步主线里）',
    from: "  return ''\r\n  + '<div class=\"page-head\"><div>'\r\n  +   '<h1 style=\"display:flex;align-items:center;gap:9px;flex-wrap:wrap\">'",
    to: "  return ''\r\n  + '<div class=\"rail\"><div class=\"rail-i on\"><span class=\"n\"><b>1</b></span>表设计</div></div>'\r\n  + '<div class=\"page-head\"><div>'\r\n  +   '<h1 style=\"display:flex;align-items:center;gap:9px;flex-wrap:wrap\">'" },

  { id: 24, desc: '排序箭头画在所有列上（分不清在按哪个排）',
    from: "      + (on ? '<span class=\"sarrow\">▲</span>' : '') + '</th>';",
    to: "      + '<span class=\"sarrow\">▲</span>' + '</th>';" },

  { id: 25, desc: '场景作用域不去重（同一条数据出现多次）',
    from: "      var k = b.ws + '|' + b.row;",
    to: "      var k = b.ws + '|' + b.row + '|' + i + '|' + out.length;" },

  { id: 26, desc: '空态不给「清掉筛选条件」按钮（用户只能自己猜怎么回去）',
    from: "      + '<button class=\"btn\" onclick=\"regResetFilter()\">清掉筛选条件</button></div>';",
    to: "      + '</div>';" },

  { id: 27, desc: '返回按钮不回摘要页（点了没反应）',
    from: "onclick=\"go(\\'regsets\\')\" title=\"回回归集摘要\"",
    to: "onclick=\"void(0)\" title=\"回回归集摘要\"" },

  /* 这条的断言**不在 check_reglist 里**，在 selfcheck 里（第 1079/1107 条：
     "每一行的「看明细」进的是那一个任务的明细"）。
     所以标 also:'selfcheck'，否则 r16 只跑 check_reglist，
     破坏改在 A、断言写在 B，永远 0 项报警——这不是断言假绿，
     是**验证脚本测错了文件**。 */
  { id: 28, desc: '页头「看明细」传死 task:0（所有行进同一份）',
    from: "onclick=\"openRegList(\\'task:' + x.run + '\\')\"",
    to: "onclick=\"openRegList(\\'task:0\\')\"",
    also: 'selfcheck' },
];

const only = process.argv.slice(2).map(Number).filter(n => !isNaN(n));
const todo = only.length ? CASES.filter(c => only.indexOf(c.id) >= 0) : CASES;

function runCheck(c) {
  const r = spawnSync('node', [CHECK], { encoding: 'utf8', timeout: 120000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const fails = (out.match(/^✗/gm) || []).length;
  const passAll = /共 全部通过/.test(out);
  let lines = out.split(/\r?\n/).filter(l => /^✗/.test(l));
  let selfFails = 0;
  /* 有些破坏的断言在 selfcheck 里（见 CASES 里的 also 字段）。
     不跑它的话，破坏改在 A、断言写在 B，永远是 0 项报警。 */
  if (c && c.also === 'selfcheck') {
    const r2 = spawnSync('node', [path.resolve(__dirname, 'selfcheck.js')],
      { encoding: 'utf8', timeout: 180000 });
    const out2 = (r2.stdout || '') + (r2.stderr || '');
    const m = out2.match(/共 (\d+) 项，通过 (\d+)，失败 (\d+)/);
    selfFails = m ? +m[3] : 0;
    lines = lines.concat(out2.split(/\r?\n/).filter(l => /^✗/.test(l)));
  }
  return { fails: fails + selfFails, ok: passAll && selfFails === 0, lines };
}

let broken = 0;   /* 破坏后仍然全绿的条数 */
let results = [];

for (const c of todo) {
  /* —— 先确认破坏串能匹配上（匹配不上等于没破坏，会假绿） —— */
  const hits = ORIG.split(c.from).length - 1;
  if (hits !== 1) {
    console.log(`[${c.id}] 破坏串匹配 ${hits} 次（必须正好 1 次）——破坏无效，请修脚本`);
    results.push({ id: c.id, desc: c.desc, bad: true, note: `匹配 ${hits} 次` });
    broken++;
    continue;
  }
  const mutated = ORIG.split(c.from).join(c.to);
  try {
    fs.writeFileSync(FILE, mutated, 'utf8');
    const r = runCheck(c);
    if (r.ok || r.fails === 0) {
      console.log(`[${c.id}] ✗ 破坏后仍然全绿 —— 断言是假的：${c.desc}`);
      results.push({ id: c.id, desc: c.desc, bad: true, note: '0 项报警' });
      broken++;
    } else {
      console.log(`[${c.id}] ✓ ${r.fails} 项报警 · ${c.desc}`);
      r.lines.slice(0, 2).forEach(l => console.log('      ' + l.trim()));
      results.push({ id: c.id, desc: c.desc, bad: false, n: r.fails });
    }
  } finally {
    /* 无条件还原：不管上面抛没抛错，文件必须回到原样。
       这个项目栽过一次 —— SIGTERM 把脚本杀掉，源码留在破坏状态。 */
    fs.writeFileSync(FILE, ORIG, 'utf8');
  }
  /* 核实真的还原了（读回来比对，不相信内存） */
  const back = fs.readFileSync(FILE, 'utf8');
  if (back !== ORIG) {
    console.log(`[${c.id}] 还原失败！文件与原始内容不一致，立即中止`);
    process.exit(2);
  }
}

/* 兜底：进程被信号杀掉时也要还原 */
['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(sig => {
  process.on(sig, () => { fs.writeFileSync(FILE, ORIG, 'utf8'); process.exit(130); });
});

console.log('\n—— 反向验证汇总 ——');
console.log(`共 ${todo.length} 条破坏，其中 ${broken} 条**没被抓到**`);
if (broken) {
  results.filter(r => r.bad).forEach(r => console.log(`  漏网：[${r.id}] ${r.desc}（${r.note}）`));
  process.exit(1);
}
console.log('全部破坏都被断言抓到。');
