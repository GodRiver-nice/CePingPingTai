/* 只验 v41 后半这三条新断言（吸底栏相关），不重跑那 11 条老破坏。
   规矩照旧：命中才破坏、MISS 也还原、每条立即落盘、finally 无条件写回。

   第 4 条会报"假绿"，但那是**已知的补偿关系**，不是漏验：
   「弹窗开着不显示 toast」这件事有两条独立的防线——
     a) openNew() 里的 clearToast()：清掉开弹窗前就挂在屏幕上的那条；
     b) toast() 里的守卫：拦住弹窗打开之后新来的那条。
   断言测的是可观测结果（toastOn === false），拆掉任意一条另一条都会补上，
   所以单独破坏 a 仍然全绿。要真正区分，得分别断言"老 toast 被清"和"新 toast 被拦"，
   但那属于测实现细节，收益不大——只要 observable 成立，用户就看不到遮挡。
   记在这里，免得下次有人把它当成漏验又改一遍。 */
const fs = require('fs');
const cp = require('child_process');
const F = '评测平台Demo.html';
const OUT = '.qa/rev_sticky.txt';

const base = fs.readFileSync(F, 'utf8');
const cases = [
  ['底栏撤掉吸底（普通静态底栏）',
   'position:sticky;bottom:-22px;',
   ''],
  ['底栏负边距撤掉（不铺满弹窗宽度）',
   'margin:16px -22px -22px;padding:14px 22px 22px;',
   'margin:16px 0 0;padding:14px 0 0;'],
  ['按钮组不贴右（回到 space-between 单行假设）',
   '.nnew-foot .row{margin-left:auto}',
   ''],
  ['打开弹窗时不收 toast',
   '  document.getElementById(\'mask\').classList.add(\'on\');\r\n  clearToast();\r\n  var inp = document.getElementById(\'newName\');',
   '  document.getElementById(\'mask\').classList.add(\'on\');\r\n  var inp = document.getElementById(\'newName\');'],
  ['toast() 里不再挡弹窗',
   '  if (document.getElementById(\'mask\').classList.contains(\'on\')){\r\n    if (t0) t0.classList.remove(\'on\');\r\n    return;\r\n  }',
   ''],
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
      const r = cp.spawnSync('node', ['.qa/check_v41.js'], { encoding: 'utf8' }).stdout || '';
      fails = r.split('\n').filter(x => x.includes('· ')).map(x => x.trim()).filter(x => x.startsWith('·'));
      note = fails.length ? '报警' : '假绿';
    }
  } catch (e) { note = 'ERR ' + e.message.slice(0, 50); }
  finally { fs.writeFileSync(F, base); }
  const tag = note === '报警' ? '✓' : note === 'MISS' ? '⚠ MISS' : note === '假绿' ? '✗ 假绿' : '⚠ ' + note;
  lines.push(`${tag}  ${name}  → ${note}${fails.length ? ' ' + fails.length + ' 条' : ''}`);
  fails.slice(0, 2).forEach(x => lines.push('      ' + x.slice(0, 70)));
  flush();
}
lines.push('');
lines.push(`小计 ${cases.length} 条：假绿 ${lines.filter(l => l.startsWith('✗')).length}，未命中 ${lines.filter(l => l.startsWith('⚠')).length}`);
flush();
console.log(lines.join('\n'));
