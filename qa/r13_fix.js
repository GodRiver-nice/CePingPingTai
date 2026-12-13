/* 反向验证 r13：专测上一轮暴露的三条假绿断言改好没有。
   [E] regKey 只用行号不带 ws   → 「键里必须有 ws」必须红
   [H] 抽屉加回「标记为 Badcase」 → 「抽屉里没有这个按钮」必须红
   [G] 清单退回读死数据 BCASE_SEED → 「本次任务不串任务」+「判定即入集」应红

   每个破坏点都先数命中次数，必须恰好 1 次；每条跑完立刻还原。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const file = path.resolve(__dirname, '..', '评测平台Demo.html');
const ORIG = fs.readFileSync(file, 'utf8');

const CASES = [
  {
    id: '[E]',
    name: 'regKey 只用行号，不带 ws',
    from: "function regKey(ws, row){ return ws + '|' + row; }",
    to:   "function regKey(ws, row){ return '' + row; }",
    shouldFail: ['键里必须有 ws']
  },
  {
    id: '[H]',
    name: '抽屉加回「标记为 Badcase」按钮',
    from: "    + (btn ? '<div class=\"rg-act\">' + btn + '</div>' : '')",
    to:   "    + (btn ? '<div class=\"rg-act\">' + btn + '</div>' : '') + '<button class=\"btn sm\" onclick=\"toast(1)\">标记为 Badcase</button>'",
    shouldFail: ['抽屉里没有']
  },
  {
    id: '[G]',
    name: '清单退回读死数据（bcaseOfRun 直读 BCASE_SEED）',
    from: '      var picked = isBadVerdict(row) || REG[regKey(wi, row.id)];',
    to:   '      var picked = BCASE_SEED.some(function(b){ return b.ws === wi && b.row === row.id; });',
    shouldFail: ['判定即入集']
  }
];

let restored = false;
function restore() {
  if (restored) return;
  restored = true;
  try { fs.writeFileSync(file, ORIG, 'utf8'); } catch (e) {}
}
process.on('exit', restore);
process.on('SIGINT', () => { restore(); process.exit(130); });
process.on('SIGTERM', () => { restore(); process.exit(143); });

function runSelf() {
  let out = '';
  try {
    out = execFileSync('node', [path.join(__dirname, 'selfcheck.js')],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 180000 });
  } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
  const fails = [];
  out.split(/\r?\n/).forEach(l => {
    const m = l.match(/^✗ (.+?)(?:\s+→|$)/);
    if (m) fails.push(m[1].trim());
  });
  const ok = (out.match(/通过 (\d+)，失败 (\d+)/) || []);
  return { fails, pass: +ok[1] || 0, fail: +ok[2] || 0 };
}

const report = [];
try {
  for (const c of CASES) {
    const cnt = ORIG.split(c.from).length - 1;
    if (cnt !== 1) { report.push({ ...c, error: `破坏串命中 ${cnt} 次（应为 1）` }); continue; }
    fs.writeFileSync(file, ORIG.replace(c.from, c.to), 'utf8');
    const r = runSelf();
    fs.writeFileSync(file, ORIG, 'utf8');
    const hit = c.shouldFail.some(k => r.fails.some(f => f.includes(k)));
    report.push({ id: c.id, name: c.name, fail: r.fail, fails: r.fails, hit, shouldFail: c.shouldFail });
  }
} finally { restore(); }

console.log('\n=== 反向验证 r13 ===\n');
let allGood = true;
report.forEach(r => {
  if (r.error) { allGood = false; console.log(`${r.id} ${r.name}\n   ✗ 脚本问题：${r.error}\n`); return; }
  if (!r.hit) allGood = false;
  console.log(`${r.id} ${r.name}\n   失败 ${r.fail} 项 → ${r.hit ? '✓ 报了' : '✗ 假绿'}`);
  if (!r.hit) console.log(`   期望报警：${r.shouldFail.join('/')}\n   实际失败：${r.fails.join(' / ') || '(无)'}`);
  console.log('');
});
console.log(allGood ? '三条假绿都修好了' : '仍有假绿');
console.log('\n=== 源码已还原 ===');
