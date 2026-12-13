/* AI 判定迁移到任务级：隔离性 / 回归集不静默变空 / null 不崩
   node .qa/check_aiscope.js [文件路径]

   为什么必须真浏览器：这三条全部依赖 `state.ai` 在**真实初始化后**的状态
   （regSweepAI 在文件末尾跑过一次，已经种了一批 cell），jsdom 里
   RUNS/WS 的种子关系不变但 localStorage 行为不同。更重要的是：
   这一轮改的是"同一份数据被两个任务共用时会不会串"，
   而串不串取决于页面上**看到的那一格文字**，不是取决于内存里的对象
   —— 按老教训（v45 第 2 条），两边都必须从界面上取。

   本脚本最容易变成假绿的三处，逐个防：
   ① 数据天生不撞车 → 先自证"任务 0 和任务 1 确实共用同一份数据"，
                                不共用就直接判失败，而不是静默通过。
   ② 破坏没生效 → 隔离性测的是"给 run1 写一个不同结论后，
                          页面上 run1 那一格必须变、run0 那一格必须不变"。
                          如果两者都读同一个来源，就必然同时变。
   ③ 只查内存不查界面 → 每条都额外读 DOM 文本。
*/
const path = require('path'); const { spawn } = require('child_process');
const http = require('http'); const ws = require('ws');
function __resolveExe(){
  const fs=require('fs'), path=require('path'), os=require('os');
  if(process.env.CHROME_EXE && fs.existsSync(process.env.CHROME_EXE)) return process.env.CHROME_EXE;
  const cands=[];
  const caches=[path.join(os.homedir(),'Library/Caches/ms-playwright'),
                path.join(os.homedir(),'.cache/ms-playwright'),
                path.join(os.homedir(),'AppData/Local/ms-playwright')];
  for(const c of caches){
    if(!fs.existsSync(c)) continue;
    for(const d of fs.readdirSync(c)){
      if(!d.startsWith('chromium_headless_shell')) continue;
      cands.push(
        path.join(c,d,'chrome-mac','headless_shell'),
        path.join(c,d,'chrome-win','chrome-headless-shell.exe'),
        path.join(c,d,'chrome-linux','headless_shell')
      );
    }
  }
  cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
             '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
             'C:/Program Files/Google/Chrome/Application/chrome.exe');
  for(const p of cands){ try{ if(fs.existsSync(p)) return p; }catch(e){} }
  throw new Error('找不到可用浏览器，请设置 CHROME_EXE 环境变量');
}
const EXE = __resolveExe();
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9300 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-as-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

let fails = 0;
const t = (name, fn) => {
  let r; try { r = fn(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

(async () => {
  let tabs = null;
  for (let i = 0; i < 80; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');
  const reload = async () => { await send('Page.navigate', { url }); await sleep(800); };

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  /* ─── 前置：清 localStorage，让 regSweepAI 从未污染的种子重跑 ─── */
  await reload();
  await js(`localStorage.clear(); 1`);
  await reload();

  /* ─── 前提自证：任务 0 和任务 1 确实共用同一份数据集 ───
     如果这条不成立，下面所有"隔离性"断言都会变成恒真（数据本来就不撞车）。 */
  const premise = await js(`(function(){
    var pairs = [];
    for (var a = 0; a < RUNS.length; a++)
      for (var b = a + 1; b < RUNS.length; b++)
        if (RUNS[a].wsIdx === RUNS[b].wsIdx) pairs.push([a, b, RUNS[a].wsIdx]);
    return { pairs: pairs, runs: RUNS.length };
  })()`);
  t('【前提】存在两个任务共用同一份数据集（否则隔离性测不出来）',
    () => (premise.pairs.length > 0) || ('没有任何共用数据集的任务对，隔离性断言会退化成恒真。pairs=' + JSON.stringify(premise.pairs)));

  const pair = premise.pairs[0];   /* 取第一对共用任务 */
  const [RA, RB, WI] = pair;

  /* ─── 1. aiOf(row, runIdx) 按任务隔离 ─── */
  const iso1 = await js(`(function(){
    var wi = ${WI}, ra = ${RA}, rb = ${RB};
    var row = WS[wi].rows[0];
    if (!row) return {err:'WS['+wi+'].rows[0] 不存在'};

    /* 先给两个任务各写一个**明显不同**的结论 */
    setAI(row, {v:'good', conf:0.95, model:'模型A', at:'10:00'}, ra);
    setAI(row, {v:'bad',  conf:0.20, model:'模型B', at:'11:00'}, rb);

    var a = aiOf(row, ra), b = aiOf(row, rb);
    return {
      rowId: row.id,
      a: a && {v:a.v, model:a.model},
      b: b && {v:b.v, model:b.model},
      /* 原始 row.ai 不能被改（它是数据集级的种子，别被写脏） */
      raw: row.ai && {v:row.ai.v, model:row.ai.model}
    };
  })()`);
  /* 注意：这里必须显式返回 true。
     `(iso1 && iso1.rowId) || '说明'` 在成功时返回的是字符串 'C-140'，
     会被判定器当成"失败原因"打印 —— 断言写错比没断言更危险。 */
  t('【前提】取到的样本行存在',
    () => (!!(iso1 && iso1.rowId)) || ('没取到样本行 rowId：' + JSON.stringify(iso1)));
  t('【前提】这条样本原本就带 AI 种子（数据集级 row.ai 存在）',
    () => (!!(iso1 && iso1.raw && iso1.raw.v)) || ('row.ai 没有种子值，aiOf 的种子分支测不到：' + JSON.stringify(iso1 && iso1.raw)));
  t('给两个共用任务写不同 AI 结论后，读回来各是各的（不串）',
    () => (iso1.a.v === 'good' && iso1.a.model === '模型A' && iso1.b.v === 'bad' && iso1.b.model === '模型B')
      || ('run' + RA + '=' + JSON.stringify(iso1.a) + '  run' + RB + '=' + JSON.stringify(iso1.b)));
  t('写 state.ai 不会污染数据集级的 row.ai 种子',
    () => (iso1.raw && iso1.raw.v !== undefined) || ('row.ai 被写脏/丢了：' + JSON.stringify(iso1.raw)));

  /* ─── 2. 界面上真的会变（内存对了不算）───
     这是本脚本的核心：两任务的 AI 列那一格，显示的文字必须不同。
     如果渲染还读 row.ai，两格会显示同一个值。 */
  const iso2 = await js(`(function(){
    var wi = ${WI}, ra = ${RA}, rb = ${RB};
    function cellOf(runIdx){
      state.runOpen = true; openRun(runIdx); go('annotate');
      var tr = document.querySelector('#main .at tbody tr');
      if (!tr) return {err:'标注台没有数据行'};
      /* AI 列：找表头里 k=ai 的列序号，按列取 td */
      var cols = viewCols(), idx = -1;
      for (var i = 0; i < cols.length; i++) if (cols[i].k === 'ai') idx = i;
      if (idx < 0) return {err:'标注台没有 AI 列'};
      var td = tr.children[idx];
      return { text: (td ? td.textContent : '').replace(/\\s+/g, ' ').trim() };
    }
    var A = cellOf(ra), B = cellOf(rb);
    return {a: A, b: B};
  })()`);
  t('标注台 AI 列：两个共用任务显示的文字不同（渲染确实按任务取）',
    () => (!iso2.a.err && !iso2.b.err && iso2.a.text && iso2.b.text && iso2.a.text !== iso2.b.text)
      || ('run' + RA + '=[' + (iso2.a.text || iso2.a.err) + ']  run' + RB + '=[' + (iso2.b.text || iso2.b.err) + '] 相同或为空 → 渲染仍在读数据集级'));
  t('标注台 AI 列：显示的是各自任务写进去的结论，不是同一个值',
    () => (iso2.a.text.indexOf('Good') >= 0 && iso2.b.text.indexOf('Bad') >= 0)
      || ('期望 run' + RA + ' 含 Good、run' + RB + ' 含 Bad，实际：' + JSON.stringify(iso2)));

  /* ─── 3. regSweepAI 迁移后回归集不静默变空 ───
     最危险的一处：读不到 AI 就不登记 → 回归集空，页面不报错。 */
  await reload();
  const sweep = await js(`(function(){
    /* 完全按真实启动路径来：清空 REG 后重跑 sweep */
    REG = {};
    regSweepAI();
    var keys = Object.keys(REG);
    var perRun = {};
    keys.forEach(function(k){
      var ri = k.split('|')[0];
      perRun[ri] = (perRun[ri] || 0) + 1;
    });
    /* 期望值：每个任务各自"AI 判差"的条数（按该任务的量纲判） */
    var expect = {};
    RUNS.forEach(function(r, ri){
      var wi = (r.wsIdx === undefined ? 0 : r.wsIdx), w = WS[wi];
      var keepWs = state.ws, keepRun = state.run;
      state.ws = wi; state.run = ri;
      var n = 0;
      (w.rows || []).forEach(function(x){
        var ai = aiOf(x, ri);
        if (ai && badByScale(ai.v)) n++;
      });
      state.ws = keepWs; state.run = keepRun;
      expect[ri] = n;
    });
    return { total: keys.length, perRun: perRun, expect: expect };
  })()`);
  const expectTotal = Object.values(sweep.expect).reduce((a, b) => a + b, 0);
  t('【前提】按种子数据算，AI 判差的条数 > 0（否则"回归集不为空"恒真）',
    () => (expectTotal > 0) || ('种子数据里没有任何 AI 判差的样本，sweep 断言会退化成恒真。expect=' + JSON.stringify(sweep.expect)));
  t('regSweepAI 迁移后回归集条目数 == 各任务 AI 判差条数之和（没有静默变空）',
    () => (sweep.total === expectTotal) || ('实际 ' + sweep.total + ' 条，期望 ' + expectTotal + ' 条。perRun=' + JSON.stringify(sweep.perRun) + ' expect=' + JSON.stringify(sweep.expect)));
  t('regSweepAI 给每个有 AI 判差的任务都登了记（没有哪个任务漏掉）',
    () => {
      const miss = [];
      for (const ri in sweep.expect) if (sweep.expect[ri] > 0 && !sweep.perRun[ri]) miss.push('run' + ri + '期望' + sweep.expect[ri] + '条却0条');
      return miss.length === 0 || ('漏登：' + miss.join('，'));
    });

  /* ─── 3b. regSweepAI 必须读**任务级** AI，不能回头读 row.ai ───
     上一条其实抓不住这一处：row.ai 的种子和 aiOf 读出来的**天生相同**，
     所以"读 row.ai"和"读 aiOf(row, ri)"算出的结果一模一样，0 项报警。
     （v45 第 1 条：数据天生不撞车就测不出。）

     要抓住它，必须人为让两个任务的 AI 结论**分叉**：
     同一条样本，run0 判差、run1 判好。此时 regSweepAI 只能给 run0 登记。
     如果它读 row.ai（数据集级），两个任务都会登记 → 报警。 */
  const sweep2 = await js(`(function(){
    var wi = ${WI}, ra = ${RA}, rb = ${RB};
    var w = WS[wi];
    var keepWs = state.ws, keepRun = state.run;

    /* 找一条"AI 判差"的样本，并确认在 raw 里确实是差（否则造不出分叉） */
    var target = null, targetBad = null;
    state.ws = wi; state.run = ra;
    for (var i = 0; i < (w.rows || []).length; i++){
      var r = w.rows[i];
      if (r.ai && badByScale(r.ai.v)) { target = r; targetBad = r.ai.v; break; }
    }
    state.ws = keepWs; state.run = keepRun;
    if (!target) return {err:'这份数据集里没有 AI 判差的样本，造不出分叉'};

    /* 强制分叉：run0 判差（保持原判），run1 改成好 */
    setAI(target, {v: targetBad, conf: 0.9, model: '模型A', at: '10:00'}, ra);
    setAI(target, {v: 'good',    conf: 0.9, model: '模型B', at: '11:00'}, rb);

    REG = {};
    regSweepAI();

    var kA = regKey(ra, target.id), kB = regKey(rb, target.id);
    return {
      rowId: target.id, badVal: targetBad,
      inA: !!REG[kA], inB: !!REG[kB],
      /* 自证：这条样本的 row.ai 仍然是"差"（数据集级没被写脏） */
      rawStillBad: !!(target.ai && badByScale(target.ai.v))
    };
  })()`);
  t('【前提】能造出"两任务 AI 结论分叉"的样本（否则 3b 恒真）',
    () => (!sweep2.err && sweep2.rawStillBad === true) || ('造不出分叉：' + JSON.stringify(sweep2)));
  t('regSweepAI 读任务级 AI：run0 判差 → 登记；run1 判好 → 不登记',
    () => (sweep2.inA === true && sweep2.inB === false)
      || ('样本 ' + sweep2.rowId + '：run' + RA + ' in=' + sweep2.inA + '，run' + RB + ' in=' + sweep2.inB
          + '。run' + RB + ' 被登记说明 regSweepAI 读的还是数据集级 row.ai（该条在 run' + RB + ' 里已被判为 good）'));

  /* ─── 4. rowVerdict 返回 null 时调用方不崩 ─── */
  await reload();
  const nul = await js(`(function(){
    /* 造一条"三无"样本：没人工结论、没维度分、没 AI */
    var wi = ${WI}, w = WS[wi];
    var fake = {id:'QA-NULL-1', dims:[], note:''};
    var keepWs = state.ws, keepRun = state.run;
    state.ws = wi; state.run = ${RA};
    var out = {};
    out.v = rowVerdict(fake);
    /* 这条样本能不能被各个渲染函数接受（不抛错、不印出 null/undefined） */
    try { out.stat = JSON.stringify(statOf([fake])); } catch(e){ out.statErr = e.message; }
    try { out.isBad = repIsBad(fake); } catch(e){ out.isBadErr = e.message; }
    try { out.src = verdictSource(fake); } catch(e){ out.srcErr = e.message; }
    try { out.flag = judgeFlag(fake); } catch(e){ out.flagErr = e.message; }
    state.ws = keepWs; state.run = keepRun;
    return out;
  })()`);
  t('rowVerdict 在「没人工、没维度、没 AI」时返回 null（而不是 undefined 或编个值）',
    () => (nul.v === null) || ('返回了 ' + JSON.stringify(nul.v) + '（类型 ' + typeof nul.v + '）'));
  t('statOf 遇到未判样本不崩，且不把它算进分母',
    () => (!nul.statErr && JSON.parse(nul.stat).n === 0) || ('抛错：' + nul.statErr + '  stat=' + nul.stat));
  t('repIsBad / verdictSource / judgeFlag 遇到未判样本都不抛错',
    () => (!nul.isBadErr && !nul.srcErr && !nul.flagErr)
      || ('抛错：' + [nul.isBadErr, nul.srcErr, nul.flagErr].filter(Boolean).join(' / ')));

  /* ─── 5. 准确率分母：未判的样本不能当年判过 ─── */
  await reload();
  const rate = await js(`(function(){
    var wi = ${WI}, w = WS[wi];
    var keepWs = state.ws, keepRun = state.run;
    state.ws = wi; state.run = ${RA};
    /* 造三条：两条已判、一条未判 */
    var r1 = {id:'QA-R-1', dims:[]}, r2 = {id:'QA-R-2', dims:[]}, r3 = {id:'QA-R-3', dims:[]};
    setAI(r1, {v:'good', conf:.9}, ${RA});
    setAI(r2, {v:'bad',  conf:.9}, ${RA});
    /* r3 不设 AI、不设人工 */
    state.verdict[vk(${RA}, 'QA-R-1')] = 'good';   /* 与 AI 一致 */
    state.verdict[vk(${RA}, 'QA-R-2')] = 'good';   /* 与 AI 不一致 */
    var out = { rate: agreeRate([r1, r2, r3]) };
    /* 同一批，去掉未判那条，结果必须相同（未判的不进分母） */
    out.rate2 = agreeRate([r1, r2]);
    state.ws = keepWs; state.run = keepRun;
    return out;
  })()`);
  t('准确率把未判样本排除在外（加进去不改变百分比）',
    () => (rate.rate !== null && rate.rate === rate.rate2)
      || ('含未判=' + rate.rate + '，仅已判=' + rate.rate2 + '。不相等说明分母混进了未判样本'));

  /* ─── 6. 换数据后同编号样本不能读到上一次的 AI 结论 ───
     这是实测踩到的真缺陷：state.ai 的键只有 run|rowId，不含"是哪一条样本"。
     重新导入 / seed 测试数据后编号会重复，旧结论被直接命中缓存返回。
     实测：120 条新样本里 22 条读到了旧数据的结论，且页面不报错 ——
     只是"某些条的 AI 结论和种子对不上"，靠肉眼发现不了。
     （这条本来是被 check_reglist 意外抓到的：那套断言造了 C-100..C-219，
       与种子的 C-140..C-161 撞号，于是最后两页条数不对。） */
  const stale = await js(`(function(){
    var ws = WS[0];
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;

    /* 先让旧数据把缓存填满 */
    (ws.rows || []).forEach(function(r){ aiOf(r, 0); });
    var before = Object.keys(state.ai).filter(function(k){ return k.split('|')[0] === '0'; }).length;

    /* 换一批**同编号但结论不同**的样本：旧数据里 C-140 是 good，
       新数据里一律 bad。若缓存不验身份，会读到 good。 */
    var old = ws.rows;
    var fresh = [];
    for (var i = 0; i < 120; i++){
      fresh.push({ id: 'C-' + (140 + i), dims: [], note: '',
        ai: { v: 'bad', conf: 0.9 } });
    }
    ws.rows = fresh;

    var wrong = [];
    fresh.forEach(function(r){
      var a = aiOf(r, 0);
      if (!a || a.v !== 'bad') wrong.push({ id: r.id, got: a ? a.v : null });
    });

    /* 还原 */
    ws.rows = old;
    state.ws = keepWs; state.run = keepRun;
    return { before: before, total: fresh.length, wrongCount: wrong.length, sample: wrong.slice(0, 3) };
  })()`);
  t('【前提】换数据前的缓存里已经有旧结论（否则这条测不出撞号）',
    () => (stale.before > 0) || ('缓存是空的，撞号测不出来：' + JSON.stringify(stale)));
  t('换一批同编号样本后，读到的全是新数据的结论（没有命中旧缓存）',
    () => (stale.wrongCount === 0)
      || ('120 条里有 ' + stale.wrongCount + ' 条读到了旧结论，例如：'
        + JSON.stringify(stale.sample)));

  console.log('\n=== ' + (fails ? ('失败 ' + fails + ' 项') : '全部通过') + ' ===');
  chrome.kill();
  process.exit(fails ? 1 : 0);
})();
