/* 反向验证 check_judgecfg：每条破坏都必须报警
   node .qa/r23_judgecfg.js [K L M ...]

   本轮最容易假绿的两条，专门设计破坏：
   · 「切回全量后比例行消失」——如果破坏成"永远渲染比例行"，必须报警
   · 「配置按任务隔离」——把 judgeCfg 的键从 state.run 改成常量，
     两个任务就会串，必须报警
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const CHK = path.resolve(__dirname, 'check_judgecfg.js');

const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

const CASES = [
  {
    k: 1,
    name: '比例行永远渲染（不受 sample 控制）→ 切回全量不消失',
    from: `  var ratioRow = (c.sample === 'part')`,
    to: `  var ratioRow = (true)`
  },
  {
    k: 2,
    name: 'judgeCfg 的键写死成 0（配置不再按任务隔离）',
    from: `function judgeCfg(){
  var k = state.run;`,
    to: `function judgeCfg(){
  var k = 0;`
  },
  {
    k: 3,
    name: 'setJudgeCfg 也写死成 0（改 A 会改到 B 上）',
    from: `function setJudgeCfg(field, val){
  var k = state.run;`,
    to: `function setJudgeCfg(field, val){
  var k = 0;`
  },
  {
    k: 4,
    name: '通道只用断言时模型下拉不禁用',
    /* 第一次写成「在 onchange 后面加个属性」—— 那不是行为改变，
       disabled 来自 `(noModel ? 'disabled ' : '')`，加属性只会让断言照样绿。
       破坏串必须真能改变行为。 */
    from: `  var modelSel = '<select class="jc-sel" ' + (noModel ? 'disabled ' : '')`,
    to: `  var modelSel = '<select class="jc-sel" ' + (false ? 'disabled ' : '')`
  },
  {
    k: 5,
    name: 'jcSet 里不 render（改了配置界面不跟着变）',
    from: `function jcSet(field, val){
  setJudgeCfg(field, val);
  render();`,
    to: `function jcSet(field, val){
  setJudgeCfg(field, val);`
  },
  {
    k: 6,
    name: 'jcDirty 永远返回 false（「已改」角标永不出现）',
    from: `  var c = state.judgeCfg[state.run];
  return !!(c && c[field] !== undefined && c[field] !== JUDGE_DEFAULTS[field]);`,
    to: `  var c = state.judgeCfg[state.run];
  return false && !!(c && c[field] !== undefined && c[field] !== JUDGE_DEFAULTS[field]);`
  },
  {
    k: 7,
    name: '共用提示不出现（sharing 恒为 1）',
    from: `  var sharedNote = sharing > 1`,
    to: `  var sharedNote = false`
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
    const from = fx(c.from), to = fx(c.to);
    const hits = orig.split(from).length - 1;
    if (hits !== 1) {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ 破坏串命中 ${hits} 次（必须恰好 1 次）。这条破坏无效，不算通过。`);
      continue;
    }
    const broken = orig.replace(from, to);
    if (broken === orig) { fails++; log(`✗ 破坏${c.k} → 替换后内容没变，破坏无效。`); continue; }
    fs.writeFileSync(FILE, broken, 'utf8');
    let res;
    try { res = runCheck(); } finally { fs.writeFileSync(FILE, orig, 'utf8'); }
    if (fs.readFileSync(FILE, 'utf8') !== orig) {
      fails++;
      log(`✗ 破坏${c.k} → **还原失败**，文件仍在破坏状态！`);
      continue;
    }
    const lines = res.out.split('\n').filter(l => l.trim().startsWith('✗'));
    if (res.code !== 0) {
      log(`✓ 破坏${c.k}（${c.name}）→ 报警 ${lines.length} 条：`);
      lines.slice(0, 3).forEach(l => log('    ' + l.trim()));
    } else {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ **0 项报警**，这条断言是假绿（或测的不是这条路）。`);
    }
  }
  log('\n=== ' + (fails ? ('反向验证失败 ' + fails + ' 项') : '全部破坏都能被抓住') + ' ===');
  process.exit(fails ? 1 : 0);
})();
