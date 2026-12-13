/* 反向验证 r14：v45 分层改造的四个关键性质。
   每条都先确认破坏串命中恰好 1 次，跑完立刻还原。

   [A] verdict 退回按行号存  → 「判定按任务隔离」必须红
   [B] regKey 退回不带 run   → 「键里必须有 run」+「各收自己那份」必须红
   [C] sceneReg 不去重       → 「场景并集去重」必须红
   [D] sceneReg 丢掉 runs    → 「场景层能说清哪几个任务」必须红
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const file = path.resolve(__dirname, '..', '评测平台Demo.html');
const ORIG = fs.readFileSync(file, 'utf8');

const CASES = [
  {
    id: '[A]',
    name: 'verdict 退回按行号存（不带 run）',
    from: "function vk(runIdx, rowId){ return (runIdx === undefined ? state.run : runIdx) + '|' + rowId; }",
    to:   "function vk(runIdx, rowId){ return '' + rowId; }",
    shouldFail: ['判定按任务隔离']
  },
  {
    id: '[B]',
    name: 'regKey 退回只用行号',
    from: "function regKey(runIdx, row){ return (runIdx === undefined ? state.run : runIdx) + '|' + row; }",
    to:   "function regKey(runIdx, row){ return '' + row; }",
    shouldFail: ['键里必须有 run']
  },
  {
    id: '[C]',
    name: 'sceneReg 不去重（同一条按任务堆成多条）',
    from: "      var k = b.ws + '|' + b.row;\r\n      if (!byKey[k]){\r\n        byKey[k] = b; byKey[k].runs = []; out.push(byKey[k]);\r\n      }",
    to:   "      var k = i + '|' + b.ws + '|' + b.row + '|' + out.length;\r\n      if (!byKey[k]){\r\n        byKey[k] = b; byKey[k].runs = []; out.push(byKey[k]);\r\n      }",
    shouldFail: ['场景回归集是并集']
  },
  {
    id: '[D]',
    name: 'sceneReg 丢掉 runs（合并后不知是谁判的）',
    from: "      if (byKey[k].runs.indexOf(i) < 0) byKey[k].runs.push(i);",
    to:   "      /* 破坏：不记来源任务 */",
    shouldFail: ['场景层的每条都能说清']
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
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 240000 });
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

console.log('\n=== 反向验证 r14（v45 分层） ===\n');
let allGood = true;
report.forEach(r => {
  if (r.error) { allGood = false; console.log(`${r.id} ${r.name}\n   ✗ 脚本问题：${r.error}\n`); return; }
  if (!r.hit) allGood = false;
  console.log(`${r.id} ${r.name}\n   失败 ${r.fail} 项 → ${r.hit ? '✓ 报了' : '✗ 假绿'}`);
  if (!r.hit) console.log(`   期望报警：${r.shouldFail.join('/')}\n   实际失败：${r.fails.join(' / ') || '(无)'}`);
  console.log('');
});
console.log(allGood ? '四个破坏点全部被抓到' : '有假绿，断言需要改');
console.log('\n=== 源码已还原 ===');
