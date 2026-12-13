/* 反向验证：侧栏「任务作用域」那 4 条断言是不是真会失败。
   规矩：命中才破坏、MISS 也还原、每条立即落盘、finally 无条件写回。 */
const fs = require('fs');
const cp = require('child_process');
const F = '评测平台Demo.html';
const OUT = '.qa/rev_scope.txt';

const base = fs.readFileSync(F, 'utf8');
const cases = [
  ['流程组无条件渲染（回到改动前）',
   "    if (grp.flow && (!state.runOpen || worker)) return;\r\n",
   "\r\n"],
  ['不画作用域标题',
   "      html += navScopeHTML();\r\n",
   "\r\n"],
  ['返回时不收起流程（只跳页）',
   "function closeRun(){\r\n  state.runOpen = false;",
   "function closeRun(){"],
  ['作用域标题里不写任务名',
   "    + '<div class=\"nav-scope-n\" title=\"' + esc(r.n) + '\">' + esc(r.n) + '</div>'",
   "    + '<div class=\"nav-scope-n\">当前任务</div>'"],
];

const lines = [];
const flush = () => fs.writeFileSync(OUT, lines.join('\n') + '\n');
flush();

for (const [name, from, to] of cases) {
  let note = '', fails = [];
  try {
    if (base.indexOf(from) < 0) { note = 'MISS'; }
    else {
      fs.writeFileSync(F, base.split(from).join(to));
      const r = cp.spawnSync('node', ['.qa/selfcheck.js'], { encoding: 'utf8' }).stdout || '';
      fails = (r.match(/^✗ .*/gm) || []).map(x => x.replace('✗ ', '').trim());
      note = fails.length ? '报警' : '假绿';
    }
  } catch (e) { note = 'ERR ' + e.message.slice(0, 50); }
  finally { fs.writeFileSync(F, base); }
  const tag = note === '报警' ? '✓' : note === 'MISS' ? '⚠ MISS' : note === '假绿' ? '✗ 假绿' : '⚠ ' + note;
  lines.push(`${tag}  ${name}  → ${note}${fails.length ? ' ' + fails.length + ' 条' : ''}`);
  fails.slice(0, 3).forEach(x => lines.push('      · ' + x.slice(0, 60)));
  flush();
}
const fake = lines.filter(l => l.startsWith('✗')).length;
const miss = lines.filter(l => l.startsWith('⚠')).length;
lines.push('');
lines.push(`小计 ${cases.length} 条：假绿 ${fake}，未命中 ${miss}`);
flush();
console.log(lines.join('\n'));
