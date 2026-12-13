/* r26：AI 总开关联动的反向验证
   node .qa/r26_aioff.js [K L M ...]    分批跑，全跑会超时

   每条 = 把一处实现故意改错 → 跑 check_aioff.js → **必须报警** → 无条件还原。

   上一轮的教训全部带过来：
   · 破坏串必须逐字取自源码；**换行符从文件真实读取**（CRLF 下写 \n 命中 0 次）
   · 破坏之后先问"行为真的变了吗"（r16#23 插进去还是空串那种无声破坏）
   · 同一段文字出现多次 → 破坏串必须带足够上下文或函数名定位
   · finally 里**无条件**还原，并把结果落盘
   · 断言分别落在"用户看得见的那一层"和"数据层"，不能只测实现的一环
*/
const fs = require('fs'); const path = require('path');
const { execFileSync } = require('child_process');

const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

const CASES = [
  { id: 1, why: 'viewCols 不再按总开关滤掉 AI 列',
    find: fx(`    if (c.t !== 'ai') return true;
    if (!aiEnabled()) return false;`),
    repl: fx(`    if (c.t !== 'ai') return true;
    if (false) return false;`) },

  { id: 2, why: 'aiOf 不按总开关返回 null（AI 列收了，结论还在）',
    find: fx(`  if (!aiEnabledOf(runIdx)) return null;`),
    repl: fx(`  if (false) return null;`) },

  { id: 3, why: 'verdictSource 在 AI 关掉后仍声称来源是 AI',
    find: fx(`  return aiOf(row) ? 'ai' : 'none';`),
    repl: fx(`  return 'ai';`) },

  { id: 4, why: 'isConfirmed 退回旧写法，把"什么都没判"算成已判',
    find: fx(`  var s = verdictSource(row);
  return s === 'manual' || s === 'dims';`),
    repl: fx(`  var s = verdictSource(row);
  return s !== 'ai';`) },

  { id: 5, why: '底部仍然印 AI 准确率（只加了一句"未启用"但数字还在）',
    find: fx(`  + (!aiEnabled()
      /* 关掉 AI 时这里**不能还印一个准确率**。`),
    repl: fx(`  + (false
      /* 关掉 AI 时这里**不能还印一个准确率**。`) },

  { id: 6, why: '底部「其中改判 N 条」不再跟着总开关收起来',
    find: fx(`  +   (aiEnabled()
      /* 「改判」＝ 人工结论 ≠ AI 结论。`),
    repl: fx(`  +   (true
      /* 「改判」＝ 人工结论 ≠ AI 结论。`) },

  /* #7 原先是"去掉 regSweepAI 里的 if (!aiEnabledOf(ri)) return;"。
     实测**测不出来** —— 那句删掉行为完全不变，因为 aiOf 已经返 null 了。
     那不是冗余保险，那是同一个不变量的第二份实现，它会让真正的错永远绿。
     所以那一句已经被删掉，这条破坏改成直接断掉 AI 关着时"AI 判差要不要登记"
     这条链：把 aiOf 的开关判断改成"只对非 AI 列生效"不可能，那就直接
     让 aiEnabledOf 在 regSweepAI 的调用路径上恒为 true（等价于有人
     把开关接到了错的任务号上 —— 这是真实会发生的错）。 */
  { id: 7, why: 'aiEnabledOf 忽略传入的任务号，regSweepAI 会问错任务',
    find: fx(`function aiEnabledOf(ri){ return judgeCfgOf(ri).enabled !== false; }`),
    repl: fx(`function aiEnabledOf(ri){ return judgeCfgOf(0).enabled !== false; }`) },

  { id: 8, why: '一致性卡在 AI 关掉后仍去算（会得出假的 100%）',
    find: fx(`  if (!aiEnabled()){
    return '<div class="card sec"><p class="sec-h">一致性</p>'
      + '<p class="sec-d">这一轮没有 AI 结论，一致率无从计算</p>'`),
    repl: fx(`  if (false){
    return '<div class="card sec"><p class="sec-h">一致性</p>'
      + '<p class="sec-d">这一轮没有 AI 结论，一致率无从计算</p>'`) },

  { id: 9, why: 'AI 判定质量卡在关掉后仍是空壳（不写原因）',
    find: fx(`  if (!aiEnabled()){
    return '<div class="card sec"><p class="sec-h">AI 判定质量</p>'
      + '<p class="sec-d">这一轮没有开 AI 判定，所以没有准确率可算</p>'`),
    repl: fx(`  if (false){
    return '<div class="card sec"><p class="sec-h">AI 判定质量</p>'
      + '<p class="sec-d">这一轮没有开 AI 判定，所以没有准确率可算</p>'`) },

  { id: 10, why: '抽屉里"这一轮不跑 AI"退回"还没跑，再等等"',
    find: fx(`                  + (!aiEnabled()
                      ? '这一轮没有启用 AI 判定，结论全部由人工给出'
                      : '本轮还没跑 AI 判定，所以没有结论和理由')`),
    repl: fx(`                  + ('本轮还没跑 AI 判定，所以没有结论和理由')`) },

  { id: 11, why: '抽屉的 pre 退回 !isConfirmed，AI 关了也说"这是 AI 初判"',
    find: fx(`  var pre = (verdictSource(row) === 'ai');`),
    repl: fx(`  var pre = !isConfirmed(row);`) },

  { id: 12, why: '争议项按钮不看总开关，AI 关了还亮着可点',
    find: fx(`  +         ((blindOn() || !aiEnabled())`),
    repl: fx(`  +         ((blindOn())`) },

  { id: 13, why: 'effFilter 不再把 dispute 退回 all（用户被困空页面）',
    find: fx(`  if (state.filter === 'dispute' && !aiEnabled()) return 'all';`),
    repl: fx(`  if (false) return 'all';`) },

  { id: 14, why: 'aiEnabled 不读任务级配置，恒为开（总开关整体失效）',
    find: fx(`function aiEnabled(){ return aiEnabledOf(state.run); }`),
    repl: fx(`function aiEnabled(){ return true; }`) },

  { id: 15, why: 'aiEnabledOf 写死读当前任务（regSweepAI 会问错任务）',
    find: fx(`function aiEnabledOf(ri){ return judgeCfgOf(ri).enabled !== false; }`),
    repl: fx(`function aiEnabledOf(ri){ return judgeCfgOf().enabled !== false; }`) },
];

const only = process.argv.slice(2).map(Number).filter(n => !isNaN(n));
const run = CASES.filter(c => !only.length || only.includes(c.id));

let bad = 0;
const log = [];
try {
  fs.writeFileSync(path.join(__dirname, '_bk_r26.html'), RAW, 'utf8');
  for (const c of run) {
    const hit = RAW.split(c.find).length - 1;
    if (hit !== 1) {
      console.log('⚠  #' + c.id + ' 破坏串命中 ' + hit + ' 次（应为 1），跳过：' + c.why);
      log.push({ id: c.id, hit, skipped: true });
      continue;
    }
    const broken = RAW.split(c.find).join(c.repl);
    /* 破坏前后必须**真的有差别**：一样的串插回去等于没破坏，
       跑出来全绿也说明不了任何事（r16#23 就是这么被骗的）。 */
    if (broken === RAW) {
      console.log('⚠  #' + c.id + ' 破坏后内容与原文相同（无效破坏），跳过');
      log.push({ id: c.id, noop: true });
      continue;
    }
    fs.writeFileSync(FILE, broken, 'utf8');
    let out = '';
    try {
      out = execFileSync(process.execPath, [path.join(__dirname, 'check_aioff.js')],
        { encoding: 'utf8', timeout: 180000 });
    } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
    const failed = (out.match(/^✗/gm) || []).length;
    if (failed > 0) {
      console.log('✓ #' + String(c.id).padStart(2) + ' 被抓（' + failed + ' 项报警）：' + c.why);
      const first = (out.match(/^✗.*$/m) || [''])[0];
      if (first) console.log('       ' + first.slice(0, 150));
    } else {
      bad++;
      console.log('✗ #' + String(c.id).padStart(2) + ' 【没被抓】' + c.why);
    }
    log.push({ id: c.id, failed, why: c.why });
    fs.writeFileSync(FILE, RAW, 'utf8');
  }
} finally {
  /* 无条件还原 —— 不管上面怎么抛、怎么退，源码必须回到原样。
     SIGTERM 不进 finally，所以这个脚本要**分批跑**（见文件头）。 */
  fs.writeFileSync(FILE, RAW, 'utf8');
  fs.writeFileSync(path.join(__dirname, 'r26_result.json'), JSON.stringify(log, null, 2), 'utf8');
  const now = fs.readFileSync(FILE, 'utf8');
  console.log('\n还原核对：' + (now === RAW ? '文件与原文一致 ✓' : '文件与原文**不一致** ✗'));
  console.log('=== ' + (bad ? ('有 ' + bad + ' 条破坏没被抓 —— 说明断言漏了这一路') : '全部被抓') + ' ===');
  process.exit(bad ? 1 : 0);
}
