/* 定向反向验证：只测两条新断言的灵敏度。
   规则反转后 selfcheck 从 340→341 全绿，但"全绿"本身不能证明断言有效——
   必须破坏实现，看它报不报。

   破坏点（每次只破坏一条，最后无条件还原）：
     [A] regSweepAI 变成空函数        → 「AI 初判入集」必须红
     [B] regSweepAI 不看已有记录        → 「不覆盖人工移出」必须红
   用 SIGTERM/SIGINT/exit 三重兜底还原，避免被 kill 时把源码留在破坏状态。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const file = path.resolve(__dirname, '..', '评测平台Demo.html');
const ORIG = fs.readFileSync(file, 'utf8');

/* 破坏串必须唯一，且不含跨行（CRLF 下写 \n 会静默不匹配，源码没改反而全绿） */
const CASES = [
  {
    id: '[A]',
    name: 'regSweepAI 变成空函数',
    from: 'function regSweepAI(){\r\n  WS.forEach(function(w, wi){',
    to:   'function regSweepAI(){\r\n  if (1) return;\r\n  WS.forEach(function(w, wi){',
    shouldFail: ['AI 初判为差']
  },
  {
    id: '[B]',
    name: 'regSweepAI 不看已有记录（覆盖人工移出）',
    from: "      if (REG[k]) return;                    /* 有过表态（含人工移出）就不碰 */",
    to:   "      if (0) return;",
    shouldFail: ['补登记不覆盖人工移出']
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

/* 跑一次 selfcheck，抓出失败的条目名 */
function runSelf() {
  let out = '';
  try {
    out = execFileSync('node', [path.join(__dirname, 'selfcheck.js')],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 180000 });
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
  }
  const fails = [];
  out.split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*✗\s*(.+)$/) || l.match(/^\s*FAIL\s*(.+)$/);
    if (m) fails.push(m[1].trim());
  });
  const okLine = (out.match(/通过 (\d+)，失败 (\d+)/) || []);
  return { out, fails, pass: +okLine[1] || 0, fail: +okLine[2] || 0 };
}

const report = [];
try {
  for (const c of CASES) {
    const cnt = ORIG.split(c.from).length - 1;
    if (cnt !== 1) { report.push({ ...c, error: `破坏串命中 ${cnt} 次（应为 1）` }); continue; }
    fs.writeFileSync(file, ORIG.replace(c.from, c.to), 'utf8');
    const r = runSelf();
    fs.writeFileSync(file, ORIG, 'utf8');   /* 每条立刻还原，别攒到最后 */
    const hit = c.shouldFail.some(k => r.fails.some(f => f.includes(k)));
    report.push({ id: c.id, name: c.name, fail: r.fail, fails: r.fails, hit,
      shouldFail: c.shouldFail });
  }
} finally {
  restore();
}

console.log('\n=== 反向验证 r12 ===\n');
let allGood = true;
report.forEach(r => {
  if (r.error) { allGood = false; console.log(`${r.id} ${r.name}\n   ✗ 脚本问题：${r.error}\n`); return; }
  const mark = r.hit ? '✓ 报了' : '✗ 假绿（破坏后仍全绿）';
  if (!r.hit) allGood = false;
  console.log(`${r.id} ${r.name}\n   失败 ${r.fail} 项 → ${mark}`);
  if (!r.hit) console.log(`   期望报警：${r.shouldFail.join(' / ')}\n   实际失败：${r.fails.join(' / ') || '(无)'}`);
  console.log('');
});
console.log(allGood ? '全部破坏都被抓到' : '有假绿，断言需要改');
console.log('\n=== 源码已还原 ===');
