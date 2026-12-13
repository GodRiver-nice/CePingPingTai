/* 反向验证 v2：逐条破坏 → 跑自查 → 必须报警 → 立即还原、立即落盘。
   v1 的两个坑（都踩了）：
     1) 破坏串没命中时（MISS）直接 continue，**没还原**——
        那条破坏留在主文件里，后面每条都因为它报警，
        看起来像"11 条全部验证通过"，实际是同一处残留在响。
     2) 结果攒在数组里最后才 print，中途被打断就一个字都拿不到。
   现在：命中才破坏，MISS 也走还原；每跑完一条立刻写文件。 */
const fs = require('fs');
const cp = require('child_process');
const F = '评测平台Demo.html';
const OUT = '.qa/rev_result.txt';

const base = fs.readFileSync(F, 'utf8');
const cases = [
  ['新建评测不建任务，只弹提示（回到旧行为）',
   "  WS.push(ws);\r\n  var wsIdx = WS.length - 1;",
   "  var wsIdx = 0;"],
  ['新建评测后不跳表设计',
   "  closeMask();\r\n  go('schema');",
   "  closeMask();"],
  ['模板页不读共用定义，改回自己写死的卡',
   "  + '<div class=\"tpl-grid\">'+TPLS.map(function(t, ti){",
   "  + '<div class=\"tpl-grid\">'+[{n:'图像竞品对标',d:'x',it:[],used:'x'}].map(function(t, ti){"],
  ['二级项不缩进（去掉 nav-sub 类）',
   "      var sub = !worker && n[5] ? ' nav-sub' : '';",
   "      var sub = '';"],
  ['badcase 从报告下面挪回一级',
   "    ['badcase','问题清单','bc','admin',0,'report']",
   "    ['badcase','问题清单','bc','admin',0]"],
  ['侧栏编号不按位置递增（表设计排到最后）',
   "    ['schema','表设计','sch','admin',1],\r\n    ['import','上传数据','imp','admin',2],",
   "    ['import','上传数据','imp','admin',2],\r\n    ['schema','表设计','sch','admin',1],"],
  ['产出文案回到写死的平行数组',
   "    var out = s.o;",
   "    var out = ['一份数据集：列 + 维度 + 规则','一张对齐好的用例表','一个带候选与基线的任务','每行一个结论','能拿去汇报的结论'][i];"],
  ['新建评测名字不去空格',
   "  var name = (state.newName || '').trim() || defaultRunName();",
   "  var name = state.newName || defaultRunName();"],
  ['新建评测不去重默认名',
   "  while (RUNS.some(function(r){ return r.n === base + (n > 1 ? ' ' + n : ''); })) n++;",
   "  n = 1;"],
  ['模板补的序号列被漏掉（列数差 1）',
   "  var out = [{k:'idx', l:'#/ID', w:64, t:'idx'}];",
   "  var out = [];"],
  ['stepNo 写死返回第 4 步',
   "  return i < 0 ? '' : '第 ' + (i + 1) + ' 步';",
   "  return '第 4 步';"],
];

const lines = [];
const flush = () => fs.writeFileSync(OUT, lines.join('\n') + '\n');
flush();

cases.forEach(([name, from, to], k) => {
  let ok = false, fails = [], note = '';
  try {
    if (base.indexOf(from) < 0) {
      note = 'MISS';
      lines.push(`⚠ MISS  ${name}（破坏串没命中源码，这条等于没验）`);
      flush();
      return;
    }
    fs.writeFileSync(F, base.split(from).join(to));
    const r = cp.spawnSync('node', ['.qa/selfcheck.js'], { encoding: 'utf8' }).stdout || '';
    fails = (r.match(/^✗ .*/gm) || []).map(x => x.replace('✗ ', '').trim());
    ok = fails.length > 0;
  } catch (e) {
    note = 'ERR ' + e.message.slice(0, 60);
  } finally {
    /* 无论成功、报警、异常、还是中途没命中，都必须把原文件写回去。
       v1 就是在 MISS 分支漏了这一步。 */
    fs.writeFileSync(F, base);
  }
  if (note.startsWith('ERR')) {
    lines.push(`⚠ ERR   ${name}（${note}）`);
  } else if (ok) {
    lines.push(`✓ ${name}  → 报警 ${fails.length} 条`);
    fails.slice(0, 3).forEach(x => lines.push('      · ' + x.slice(0, 46)));
  } else {
    lines.push(`✗ 假绿 ${name}  → 删掉对应实现后自查仍然全绿（${fails.length} 条红）`);
  }
  flush();
});

const fake = lines.filter(l => l.startsWith('✗ 假绿')).length;
const miss = lines.filter(l => l.startsWith('⚠')).length;
lines.push('');
lines.push(`小计：${cases.length} 条，假绿 ${fake} 条，未命中 ${miss} 条`);
flush();
console.log(lines.join('\n'));
