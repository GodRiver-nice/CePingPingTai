/* 反向验证 check_aiscope：每条破坏都必须让断言报警。
   node .qa/r22_aiscope.js [K L M ...]

   为什么必须做：13 项全绿可能只是因为"它们根本没走到要测的地方"。
   本轮特别要防的两种假绿：
   ① 破坏没生效（改的字符串在源码里根本不存在）→ 破坏后先比对字节数变化
   ② 断言测的不是被破坏的那条路（例如破坏 rowVerdict 却断言 aiOf）

   每条都：破坏 → 跑 → 必须失败 → finally 无条件还原 → 读回核实。
   分批跑：node .qa/r22_aiscope.js 1 2 3
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const CHK = path.resolve(__dirname, 'check_aiscope.js');

/* **换行符必须从真实文件里取。**
   模板字符串里写 `\n`，而源文件是 CRLF —— 跨行的破坏串会命中 0 次，
   脚本报"破坏串失效"，看起来像断言的问题是，其实是我写错了。
   （v45 第 1 条教训：破坏没生效 ≠ 断言假绿，先怀疑破坏串。）
   下面所有 CASES 的 from/to 都把 `\n` 当占位符，用这个函数统一换成真实换行。 */
const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

/* 每条破坏串都**逐字**取自当前源码，命中 0 次直接报"破坏串失效" */
const CASES = [
  {
    k: 1,
    name: 'aiOf 忽略 runIdx，退化成读 row.ai（旧行为＝串任务）',
    from: `  var k = vk(runIdx, row.id);
  if (state.ai[k]) return state.ai[k];`,
    to: `  var k = vk(runIdx, row.id);
  if (false) return state.ai[k];`
  },
  {
    k: 2,
    name: 'regSweepAI 退回读 row.ai（不是 aiOf(row, ri)）',
    from: `      var ai = aiOf(row, ri);
      if (!ai) return;`,
    to: `      var ai = row.ai ? {v: row.ai.v, conf: row.ai.conf} : null;
      if (!ai) return;`
  },
  {
    k: 3,
    name: 'rowVerdict 在 AI 缺失时编一个值（不让它返回 null）',
    from: `  var ai = aiOf(row);            /* 走唯一入口，不直接读 row.ai */
  return ai ? ai.v : null;`,
    to: `  var ai = aiOf(row);            /* 走唯一入口，不直接读 row.ai */
  return ai ? ai.v : 'same';`
  },
  {
    k: 4,
    name: 'AI 列渲染退回读 row.ai（界面串任务）',
    from: `      var ai = aiOf(row);
      if (!ai) return '<td><span class="aimark"><s style="background:#D8DEE8"></s>未判</span></td>';`,
    to: `      var ai = row.ai ? {v: row.ai.v, conf: row.ai.conf} : null;
      if (!ai) return '<td><span class="aimark"><s style="background:#D8DEE8"></s>未判</span></td>';`
  },
  {
    k: 5,
    name: 'agreeRate 分母混进未判样本（未判的也当年判过）',
    /* 原来想破坏 changed 那行的 isConfirmed —— 但那条是**无效破坏**：
       a 为 null 时短路，去掉 isConfirmed 结果完全一样，行为没变。
       真正影响"未判样本进不进分母"的是 confirmed 这一行。
       而且这三行同文出现（agreeRate / 标注台 / 另一处），必须带函数名定位。 */
    from: `function agreeRate(rows){
  var confirmed = rows.filter(isConfirmed).length;`,
    to: `function agreeRate(rows){
  var confirmed = rows.length;`
  },
  {
    k: 6,
    name: 'setAI 忽略 runIdx（写回数据集级，两任务互相覆盖）',
    from: `function setAI(row, val, runIdx){
  if (!row) return;
  var k = vk(runIdx, row.id);
  state.ai[k] = val;`,
    to: `function setAI(row, val, runIdx){
  if (!row) return;
  var k = vk(undefined, row.id);
  state.ai[k] = val;`
  },
  {
    k: 7,
    name: 'aiOf 命中缓存时不验身份（换数据后读到旧结论）',
    from: `    if (state.ai[k]._row === row) return state.ai[k];`,
    to: `    if (true) return state.ai[k];`
  }
];

let fails = 0;
const log = s => console.log(s);

function runCheck() {
  try {
    const out = execFileSync(process.execPath, [CHK], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status || 1, out: (e.stdout || '') + (e.stderr || '') };
  }
}

const picks = process.argv.slice(2).map(Number).filter(n => !isNaN(n));
const todo = picks.length ? CASES.filter(c => picks.includes(c.k)) : CASES;

(async () => {
  for (const c of todo) {
    const orig = fs.readFileSync(FILE, 'utf8');
    /* from/to 里写的是 `\n`，统一换成文件真实换行再匹配 */
    const from = fx(c.from), to = fx(c.to);
    const hits = orig.split(from).length - 1;
    if (hits !== 1) {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ 破坏串命中 ${hits} 次（必须恰好 1 次）。这条破坏无效，不算通过。`);
      continue;
    }
    const broken = orig.replace(from, to);
    if (broken === orig) {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ 替换后内容没变，破坏无效。`);
      continue;
    }
    fs.writeFileSync(FILE, broken, 'utf8');
    let res;
    try {
      res = runCheck();
    } finally {
      /* 无条件还原 —— 上一轮的教训：finally 里也要能扛住异常 */
      fs.writeFileSync(FILE, orig, 'utf8');
    }
    const back = fs.readFileSync(FILE, 'utf8');
    if (back !== orig) {
      fails++;
      log(`✗ 破坏${c.k} → **还原失败**，文件仍处于破坏状态！请立刻从 .qa/_v46_clean_baseline.html 恢复。`);
      continue;
    }
    const reallyFailed = res.code !== 0;
    const failLines = res.out.split('\n').filter(l => l.trim().startsWith('✗'));
    if (reallyFailed) {
      log(`✓ 破坏${c.k}（${c.name}）→ 断言报警 ${failLines.length} 条：`);
      failLines.slice(0, 3).forEach(l => log('    ' + l.trim()));
    } else {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ **0 项报警**，说明这条断言是假绿（或者测的不是这条路）。`);
    }
  }
  log('\n=== ' + (fails ? ('反向验证失败 ' + fails + ' 项') : '全部破坏都能被抓住') + ' ===');
  process.exit(fails ? 1 : 0);
})();
