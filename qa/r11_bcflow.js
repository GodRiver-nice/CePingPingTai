/* 反向验证：判定即入集这套改造，每条断言都必须能真报警。
   做法：故意把实现破坏一处 → 跑 selfcheck → 必须看到红 → 无条件还原。

   这个脚本第一版被 SIGTERM 杀了，而且 `finally` 没兜住——文件停在破坏状态。
   三条纪律因此加严（都是实测踩出来的）：
     ① selfcheck 本身要跑 60s 左右，8 条串行 = 8 分钟，必须后台跑并留足超时；
     ② SIGTERM 不进 finally，所以每条破坏后**立刻**用原始内容兜底还原，
        并且进程退出前再还原一次（process.on exit / SIGINT / SIGTERM）；
     ③ 破坏串必须是**唯一**的，且不能跨行（文件是 CRLF，写 '\n' 会静默不匹配）。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const RAW = fs.readFileSync(FILE, 'utf8');

function restore(){ try { fs.writeFileSync(FILE, RAW); } catch(e){} }
process.on('exit', restore);
process.on('SIGINT', () => { restore(); process.exit(1); });
process.on('SIGTERM', () => { restore(); process.exit(1); });

function runCheck(){
  try {
    return execFileSync('node', [path.join(__dirname, 'selfcheck.js')], { encoding: 'utf8', timeout: 180000 });
  } catch (e) {
    return (e.stdout || '') + (e.stderr || '');
  }
}

/* 每条破坏必须**命中且唯一**：count 是原文里出现的次数，>1 就说明可能改错地方 */
const CASES = [
  {
    id: 'A', name: '判差不入集（regAfterJudge 判完直接返回 false）',
    from: '  if (!row) return false;',
    to:   '  if (!row) return false; return false;',
    want: /判定即入集/
  },
  {
    id: 'B', name: '移出后又被判差自动带回（regTake 只挡 in，放过 out）',
    from: '  if (REG[k]) return false;',
    to:   '  if (REG[k] && REG[k].st === \'in\') return false;',
    want: /移出之后|幂等/
  },
  {
    id: 'C', name: 'AI 初判也自动入集（去掉 src==ai 的拦截）',
    from: '  if (src === \'ai\') return false;',
    to:   '  if (false) return false;',
    want: /AI 初判为差的样本/
  },
  {
    id: 'D', name: '回归集不落盘（saveReg 变空函数）',
    from: '  try { localStorage.setItem(\'eval_reg\', JSON.stringify(REG)); } catch(e){}',
    to:   '  try { } catch(e){}',
    want: /落盘/
  },
  {
    id: 'E', name: '按任务重复入集（regKey 只用行号，丢掉 ws）',
    from: 'function regKey(ws, row){ return ws + \'|\' + row; }',
    to:   'function regKey(ws, row){ return String(row); }',
    want: /共用同一张表/
  },
  {
    id: 'F', name: '报告页口径退回按数据集数',
    from: '  var bcN = bcaseOfRun(state.run).length;',
    to:   '  var bcN = BCASE.filter(function(b){ return b.ws === state.ws; }).length;',
    want: /条数与点进去看到的完全一致|这份数据/
  },
  {
    id: 'G', name: '清单退回读死数据（bcaseOfRun 直接返回 BCASE_SEED）',
    from: '  var keepWs = state.ws, keepRun = state.run;',
    to:   '  return BCASE_SEED.filter(function(b){ return b.run === runIdx; }); var keepWs = state.ws, keepRun = state.run;',
    want: /不串任务|判定即入集|条数与点进去|卡片/
  },
  {
    id: 'H', name: '抽屉退回两个按钮（把「标记为 Badcase」加回来）',
    from: '    + regLineHTML(row)',
    to:   '    + regLineHTML(row) + \'<button class="btn">标记为 Badcase</button>\'',
    want: /回归集|按钮|函数/
  }
];

function countOf(s, sub){
  let n = 0, i = 0;
  while ((i = s.indexOf(sub, i)) >= 0){ n++; i += sub.length; }
  return n;
}

const log = [];
let pass = 0, fail = 0, miss = 0;
for (const c of CASES){
  const n = countOf(RAW, c.from);
  if (n === 0){ log.push(`MISS  [${c.id}] ${c.name} → 破坏串没找到`); miss++; continue; }
  if (n > 1){ log.push(`MISS  [${c.id}] ${c.name} → 破坏串出现 ${n} 次，可能改错地方`); miss++; continue; }
  fs.writeFileSync(FILE, RAW.replace(c.from, c.to));
  let out = '';
  try { out = runCheck(); } finally { restore(); }
  const reds = out.split('\n').filter(l => /✗/.test(l)).join(' | ');
  if (reds && c.want.test(out)){ pass++; log.push(`OK    [${c.id}] ${c.name}`); }
  else { fail++; log.push(`FAIL  [${c.id}] ${c.name} → 没报警或报的不是这条。红了：${reds || '(全绿)'}`); }
  fs.writeFileSync(path.join(__dirname, 'r11_bcflow.log'), log.join('\n') + '\n');
}

restore();
fs.writeFileSync(path.join(__dirname, 'r11_bcflow.log'), log.join('\n') + '\n');
console.log(log.join('\n'));
console.log(`\n=== 反向验证 ${pass}/${CASES.length} 通过，${fail} 失败，${miss} 未命中 ===`);
console.log(fs.readFileSync(FILE, 'utf8') === RAW ? '文件已还原' : '!!! 文件没还原');
