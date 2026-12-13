/* 反向验证：修过的「切片分组」断言还抓不抓得住写死的分组
   node .qa/r25_slice.js

   我改这条断言是因为 aiQualityCard 新增了 .tbl，导致
   `.tbl thead th` 取 [0] 拿到别人的表头。改的是**定位方式**，
   所以必须验证"判据本身没被削弱"：
   把切片分组改成写死的四条，这条断言仍然要红。
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

/* 切片表的表头是 viewReport 里内联拼的（三套量纲三份），
   把其中一份写死，断言必须报"Agent 切片表头没换"。
   注：`sliceBody = groups.map(...)` 在同文件出现 3 次（三套量纲各一份），
   无法唯一定位，所以不拿它做破坏——无效破坏不算通过，但也不该为了凑数
   而硬造一条改不动的破坏。 */
const CASES = [
  {
    k: 1,
    name: '切片表头写死成「提示词类型」→ Agent/结构化的表头不会跟着变',
    from: `    sliceHead = '<th>步数分档</th><th style="width:90px">样本数</th><th style="width:170px">通过率</th>'`,
    to: `    sliceHead = '<th>提示词类型</th><th style="width:90px">样本数</th><th style="width:170px">通过率</th>'`
  }
];

let fails = 0;
for (const c of CASES) {
  const orig = fs.readFileSync(FILE, 'utf8');
  const from = fx(c.from), to = fx(c.to);
  const hits = orig.split(from).length - 1;
  if (hits !== 1) { fails++; console.log(`✗ 破坏${c.k} 命中 ${hits} 次，无效`); continue; }
  fs.writeFileSync(FILE, orig.replace(from, to), 'utf8');
  let code = 0, out = '';
  try {
    out = execFileSync(process.execPath, [path.resolve(__dirname, 'selfcheck.js')], { encoding: 'utf8' });
  } catch (e) {
    code = e.status || 1;
    out = (e.stdout || '') + (e.stderr || '');
  } finally {
    fs.writeFileSync(FILE, orig, 'utf8');
  }
  if (fs.readFileSync(FILE, 'utf8') !== orig) { fails++; console.log(`✗ 破坏${c.k} 还原失败！`); continue; }
  const lines = out.split('\n').filter(l => l.includes('切片分组来自这张表的数据'));
  if (code !== 0 && lines.some(l => l.includes('✗'))) {
    console.log(`✓ 破坏${c.k}（${c.name}）→ 断言报警：`);
    lines.filter(l => l.includes('✗')).slice(0, 2).forEach(l => console.log('    ' + l.trim()));
  } else {
    fails++;
    console.log(`✗ 破坏${c.k}（${c.name}）→ 0 项报警，修过的断言被削弱了`);
  }
}
console.log('\n=== ' + (fails ? `失败 ${fails} 项` : '全部通过') + ' ===');
process.exit(fails ? 1 : 0);
