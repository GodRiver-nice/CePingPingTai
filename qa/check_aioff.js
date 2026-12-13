/* 关闭 AI 后的整页联动：AI 列 / 整体列 / 底部 / 争议项 / 抽屉 / 报告卡 / 回归集
   node .qa/check_aioff.js [文件路径]

   ------------------------------------------------------------------
   为什么这个脚本必须存在：用户对"关掉后怎么办"的原话是「整列不出现」。
   但"列不出现"只是**可见的那一处**。真正会出事的是它周围的人：
   · 底部还印「AI 准确率 93%」—— 用户连 AI 判了啥都没看见
   · 底部「其中改判 0 条」、「非盲一致率 100.0%」—— 恒等式造出来的假数字，
     看起来非常确定，比"没有数"危险得多
   · 整体列仍然预选着 AI 的结论 —— 列收了、答案还在
   · 抽屉里还在讲"AI 理由"
   · 「争议项」筛选还亮着，点进去一半判据永远不成立
   · regSweepAI 还按 AI 判差往回归集里收 —— 收的是用户从没见过的结论
   这些全部是"AI 的结论还在，只是旁边那股说明不见了"，
   最难被发现，也最容易让用户不再信这个页面。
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
const PORT = 9500 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-ao-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || 'fail');
    return r.result.value;
  };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');
  const reload = async () => { await send('Page.navigate', { url }); await sleep(800); };

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await reload();
  await js(`localStorage.clear(); 1`);
  await reload();

  /* 挑一个有 AI 种子的任务，先在 AI 开着的情况下取基线，
     关掉后再取一遍，两组对照 —— 只看"关掉后有没有"容易被
     "本来就一直是空"骗过（查 null 的 length 恒真）。 */
  const pick = await js(`(function(){
    for (var i = 0; i < RUNS.length; i++){
      var w = WS[RUNS[i].wsIdx === undefined ? 0 : RUNS[i].wsIdx];
      if (w && (w.rows||[]).some(function(r){ return !!r.ai; })) return { ri: i, n: (w.rows||[]).length };
    }
    return { err: '没有任何带 AI 种子的任务' };
  })()`);
  if (pick.err) { console.log('✗ ' + pick.err); process.exit(1); }
  const RI = pick.ri;

  const openAnn = async () => {
    await js(`state.runOpen=true; openRun(${RI}); go('annotate'); state.filter='all'; state.q=''; render(); 1`);
    await sleep(320);
  };
  const readAnn = `(function(){
    var th = [].slice.call(document.querySelectorAll('.atwrap thead th')).map(function(e){ return e.textContent.trim(); });
    var foot = document.querySelector('.afoot');
    var rowsHTML = document.querySelectorAll('.atwrap tbody tr').length;
    /* 判定列里的每个按钮：带 .pre 的是"来自 AI 的预选" */
    var pre = document.querySelectorAll('.atwrap .gsbmini button.pre, .atwrap .jcell button.pre').length;
    var disputeBtn = [].slice.call(document.querySelectorAll('.seg button')).filter(function(b){
      return b.textContent.indexOf('争议项') >= 0; })[0];
    return {
      th: th, hasAITh: th.some(function(s){ return s.indexOf('AI') >= 0; }),
      foot: foot ? foot.textContent.replace(/\\s+/g,' ').trim() : '',
      rowsHTML: rowsHTML,
      preCount: pre,
      disputeDisabled: disputeBtn ? disputeBtn.disabled : null,
      disputeOn: disputeBtn ? disputeBtn.classList.contains('on') : null
    };
  })()`;

  /* ─── 基线：AI 开着 ─── */
  await js(`judgeCfgOf(${RI}).enabled !== false || setJudgeCfg('enabled', true); state.run=${RI}; setJudgeCfg('enabled', true); 1`);
  await openAnn();
  const on = await js(readAnn);
  t('【基线】AI 开着时标注台有 AI 列（不然下面"关掉后没有"无从比较）',
    () => (on.hasAITh) || ('表头：' + JSON.stringify(on.th)));
  t('【基线】AI 开着时底部印着 AI 准确率', () => (on.foot.indexOf('AI 准确率') >= 0) || ('底部：' + on.foot));
  t('【基线】AI 开着时底部有「其中改判 N 条」', () => (on.foot.indexOf('改判') >= 0) || ('底部：' + on.foot));
  t('【基线】AI 开着时至少有 1 条判定列是 AI 预选的（.pre）',
    () => (on.preCount >= 1) || ('pre=' + on.preCount + '，样本数据里没有 AI 预选，下面的检查会失去意义'));
  t('【基线】AI 开着时「争议项」可点', () => (on.disputeDisabled === false) || ('disabled=' + on.disputeDisabled));

  /* ─── 关掉 AI ─── */
  await js(`state.run=${RI}; setJudgeCfg('enabled', false); render(); 1`);
  await sleep(300);
  await openAnn();
  const off = await js(readAnn);
  const offApi = await js(`(function(){
    var w = WS[RUNS[${RI}].wsIdx === undefined ? 0 : RUNS[${RI}].wsIdx];
    var withSeed = w.rows.filter(function(r){ return !!r.ai; }).length;
    return { withSeed: withSeed, aiOfNull: aiOf(w.rows[0], ${RI}) === null,
             storedKeys: Object.keys(state.ai).length };
  })()`);

  t('关掉后标注台**整列不出现**（表头里找不到 AI 字样）',
    () => (!off.hasAITh) || ('表头仍有：' + JSON.stringify(off.th)));
  /* 判据要落在"有没有印出那个数"，不能落在"有没有出现这个词"——
     关掉后底部那句是「全部人工判，不算 AI 准确率」，里面**就有**「AI 准确率」
     四个字。按词匹配会把它判成"还在印准确率"，而它恰恰是在说"不印了"。
     这是"断言绑死文案"的一种变形：绑的是**否定句里的同一个词**。 */
  t('关掉后底部不再印出 AI 准确率的数字（不是靠词出现与否判断）',
    () => {
      if (/AI 准确率\s*[\d.]+\s*%/.test(off.foot)) return '仍有数字：' + off.foot;
      if (/\d+\s*\/\s*\d+，/.test(off.foot)) return '仍有分子分母：' + off.foot;
      return true;
    });
  t('关掉后底部说清「本轮未启用 AI，全部人工判」',
    () => (off.foot.indexOf('未启用') >= 0 && off.foot.indexOf('人工判') >= 0) || ('底部：' + off.foot));
  t('关掉后「其中改判 N 条」也不出现（AI 关了它恒为 0，是数字上的谎）',
    () => (off.foot.indexOf('改判') < 0) || ('底部仍有：' + off.foot));
  t('关掉后整体判定列不再预选 AI 的结论（列收了、答案也得收）',
    () => (off.preCount === 0) || ('仍有 ' + off.preCount + ' 个 .pre 预选按钮'));
  t('关掉后「争议项」置灰，且说清原因（没有 AI 置信度可比）',
    () => (off.disputeDisabled === true) || ('disabled=' + off.disputeDisabled));
  t('关掉后表格仍有行（不是把整张表都收掉了）',
    () => (off.rowsHTML > 0) || ('tbody 行数 ' + off.rowsHTML));

  /* 「已判 0 条」是这个任务一条都没人判过时的正确显示。
     但**如果样本里本来就有维度判定**，"没 AI 但有维度"必须仍算已判 ——
     这是 isConfirmed 的新旧写法唯一会分开的场景：
     旧写法 `!== 'ai'` 会把 'none'（没 AI 也没人判）也算成已判，
     新写法只认 manual / dims。光看"总共 0 条"分辨不出来，
     因为 0 条在任何写法下都是 0。所以要造一条"有维度、无 AI"的样本单独量。 */
  const confNone = await js(`(function(){
    state.run = ${RI};
    setJudgeCfg('enabled', false);
    var w = WS[RUNS[${RI}].wsIdx === undefined ? 0 : RUNS[${RI}].wsIdx];
    /* 直接量 isConfirmed 对"没有人工、没有维度"的样本返回什么 */
    var blank = w.rows.filter(function(r){
      return !state.verdict[vk(${RI}, r.id)] && !(r.dims||[]).some(function(d){ return !!d.t; });
    })[0];
    var r1 = blank ? isConfirmed(blank) : null;
    var src1 = blank ? verdictSource(blank) : null;

    /* **种子数据里一条带维度判定的样本都没有**（withDims 实测 0）。
       所以"维度仍算已判"这件事在真数据上永远测不到 —— 数据天生不撞车，
       断言只会恒定地跳过。必须**自己造一条**：临时给某行塞一个 d.t，
       量完立刻还原。不造样本就等于没有这条断言。 */
    var probe = w.rows[0];
    var keepDims = probe.dims;
    probe.dims = [{ n: '临时维度', w: 50, t: 'good' }];
    var r2 = isConfirmed(probe);
    var src2 = verdictSource(probe);
    probe.dims = keepDims;

    return { blankSrc: src1, blankConfirmed: r1,
             dimConfirmed: r2, dimSrc: src2,
             hasBlank: !!blank, probeId: probe.id };
  })()`);
  t('【前提】AI 关掉时，样本里存在"既没人工也没维度"的条目',
    () => (confNone.hasBlank) || '没有这种样本，下面两条测不出来');
  t('AI 关掉 + 谁都没判的条目，isConfirmed 必须为 false（不然"已判"数虚高）',
    () => (confNone.blankConfirmed === false)
      || ('isConfirmed=' + confNone.blankConfirmed + '（来源 ' + confNone.blankSrc + '）。'
        + '若为 true，说明"什么都没判"被算成了已判'));
  t('有维度判定的条目仍算已判（维度加权就是人的结论，不能一刀切成未判）',
    () => {
      if (confNone.dimSrc !== 'dims') return '造出来的样本来源是 ' + confNone.dimSrc + '，前提不成立';
      return (confNone.dimConfirmed === true) || ('isConfirmed=' + confNone.dimConfirmed);
    });

  /* 关键：AI 判定数据本身没被删 */
  t('【前提】这个任务的数据集本来有 ' + offApi.withSeed + ' 条 AI 种子',
    () => (offApi.withSeed > 0) || '没有种子，下面的"数据没被删"测不出来');
  t('关掉后 aiOf 对活动样本返 null（AI 结论读不出来了）',
    () => (offApi.aiOfNull === true) || ('aiOf 仍返回值'));
  t('关掉后 state.ai 里的历史结论**没有被删**（"配置没被清掉"得真成立）',
    () => (offApi.storedKeys > 0) || ('state.ai 是空的，说明关开关时把数据清了'));

  /* ─── 争议项：停在 dispute 时关掉 AI，不能被困在空页面 ─── */
  const stuck = await js(`(function(){
    state.run = ${RI};
    setJudgeCfg('enabled', true); render();
    go('annotate'); state.filter = 'dispute'; render();
    var n1 = document.querySelectorAll('.atwrap tbody tr').length;
    setJudgeCfg('enabled', false); render();
    var n2 = document.querySelectorAll('.atwrap tbody tr').length;
    var onBtn = [].slice.call(document.querySelectorAll('.seg button')).filter(function(b){
      return b.classList.contains('on'); })[0];
    return { nDisp: n1, nAfter: n2, onLabel: onBtn ? onBtn.textContent.trim() : null,
             effF: effFilter(), rawF: state.filter };
  })()`);
  t('【前提】「争议项」在 AI 开着时能筛出东西（否则后面"变空"测不出来）',
    () => (stuck.nDisp > 0) || ('争议项筛出 ' + stuck.nDisp + ' 行，样本里没有争议项'));
  t('停在「争议项」上关掉 AI，表格不会变成 0 行（用户会被困在空页面）',
    () => (stuck.nAfter > 0) || ('关掉后 ' + stuck.nAfter + ' 行'));
  t('此时高亮的按钮是「全部」而不是灰着的「争议项」（口径只有一处）',
    () => {
      if (stuck.effF !== 'all') return 'effFilter 返回 ' + stuck.effF;
      if (stuck.onLabel !== '全部' && stuck.onLabel !== '待判' && stuck.onLabel !== '已判')
        return '高亮在「' + stuck.onLabel + '」上';
      return true;
    });

  /* ─── 抽屉：还在讲 AI 理由吗 ─── */
  const drawer = await js(`(function(){
    state.run = ${RI}; state.filter = 'all';
    var w = WS[RUNS[${RI}].wsIdx === undefined ? 0 : RUNS[${RI}].wsIdx];
    var r = w.rows.filter(function(x){ return !!x.ai; })[0] || w.rows[0];
    setJudgeCfg('enabled', false); render();
    openDrawer(r.id);
    var dr = document.getElementById('drawer');
    var txt = dr ? dr.textContent.replace(/\\s+/g,' ') : '';
    /* 两件事分开查，不能混成"出现了 AI 理由四个字"：
       ① 有没有把 AI 的结论当理由讲（模型名 + 置信度 0.xx）
       ② 有没有说清"这一轮不跑 AI"（而不是"还没跑，再等等"） */
    var hasConfNum = /置信度\\s*[\\d.]+/.test(txt);
    var hasModelLine = txt.indexOf('AI 理由（') >= 0;
    var saysOff = txt.indexOf('这一轮没有启用 AI') >= 0;
    var saysPending = txt.indexOf('本轮还没跑 AI') >= 0;
    /* 抽屉底部那句「当前为 AI 初判，点上方按钮确认或改判」也得查。
       它原来由 !isConfirmed(row) 控制 —— AI 关掉后仍然成立，
       于是抽屉里明说"这是 AI 判的"，而这一轮 AI 根本没参与。
       注意：这段注释在**模板字符串里面**，不能出现反引号，
       否则模板会被提前闭合，整个脚本报 missing )。 */
    var saysPre = txt.indexOf('当前为 AI 初判') >= 0;
    return { id: r.id, hasConfNum: hasConfNum, hasModelLine: hasModelLine,
             saysOff: saysOff, saysPending: saysPending, saysPre: saysPre, seg: txt.slice(0, 200) };
  })()`);
  t('关掉后抽屉里不再显示 AI 理由（没有模型名、没有置信度数字）',
    () => (!drawer.hasConfNum && !drawer.hasModelLine)
      || ('仍有 AI 理由段：置信度数字=' + drawer.hasConfNum + ' 模型行=' + drawer.hasModelLine));
  t('关掉后抽屉不再说「当前为 AI 初判，点上方确认或改判」',
    () => (!drawer.saysPre) || '抽屉里仍写着「当前为 AI 初判」，但这一轮 AI 没参与');
  t('关掉后抽屉说的是「这一轮没有启用 AI」，不是「还没跑，再等等」',
    () => (drawer.saysOff && !drawer.saysPending)
      || ('saysOff=' + drawer.saysOff + ' saysPending=' + drawer.saysPending + ' 片段：' + drawer.seg));

  /* ─── 报告页：AI 判定质量卡与一致性卡 ───
     **读的必须是渲染出来的那一层。** 上一版这里用 body.textContent，
     结果把内联 <script> 的源码也读进去了 —— 源码里有 '100.0%' 这个字面量
     （toFixed(1) 的格式串），于是"关掉 AI 后不该出现的假 100%"这条
     永远红，而页面上其实一个字都没印。
     「在 textContent 里」≠「看得见」，这条以前栽过（注释里的旧 CSS 骗断言）。
     所以只读 #main 这个真的渲染容器。 */
  const rep = await js(`(function(){
    state.run = ${RI};
    setJudgeCfg('enabled', false);
    /* **先造一条人工判定，再去看一致性卡。**
       不造的话 confirmed=0 → agreeRate 直接返回 null → 印「—」，
       和"AI 关掉这一支"的输出一模一样，这条断言就测不出任何东西
       （反向验证 #8 实测没被抓，就是栽在这里）。
       有了人工判定，正确的实现印「—」（因为没有 AI 可对标），
       而错误的实现会算出 100.0%（changed 恒为 0）—— 这才分得开。 */
    var w = WS[RUNS[${RI}].wsIdx === undefined ? 0 : RUNS[${RI}].wsIdx];
    var probe = w.rows.filter(function(r){ return !state.verdict[vk(${RI}, r.id)]; })[0];
    if (probe) state.verdict[vk(${RI}, probe.id)] = 'good';
    render();
    go('report');
    var main = document.getElementById('main');
    var txt = (main ? main.textContent : '').replace(/\\s+/g,' ');
    var i = txt.indexOf('AI 判定质量');
    var j = txt.indexOf('一致性');
    /* 一致性卡单独取一段：从标题到下一个卡片标题之间，避免把别的卡的百分比算进来 */
    var creep = '';
    if (j >= 0){
      var ci = [].slice.call(document.querySelectorAll('.card.sec')).filter(function(c){
        var h = c.querySelector('.sec-h'); return h && h.textContent.indexOf('一致性') >= 0;
      })[0];
      creep = ci ? ci.textContent.replace(/\\s+/g,' ') : '';
    }
    var out = {
      hasQuality: i >= 0, hasConsistency: j >= 0,
      qualitySeg: i >= 0 ? txt.slice(i, i + 160) : '',
      consSeg: creep || (j >= 0 ? txt.slice(j, j + 160) : ''),
      fake100: txt.indexOf('100.0%') >= 0,
      where: txt.indexOf('100.0%') >= 0 ? txt.slice(Math.max(0,txt.indexOf('100.0%')-90), txt.indexOf('100.0%')+30) : '',
      probeId: probe ? probe.id : null
    };
    if (probe) delete state.verdict[vk(${RI}, probe.id)];
    return out;
  })()`);
  t('报告页关掉 AI 后「AI 判定质量」卡说清原因，不是留一个空壳',
    () => (rep.hasQuality && rep.qualitySeg.indexOf('没有开') >= 0) || ('片段：' + rep.qualitySeg));
  t('报告页关掉 AI 后一致性卡写「—」，不当成 100%',
    () => {
      if (!rep.hasConsistency) return '找不到一致性卡';
      /* **只查"有没有 —"太弱**：agreeRate 返回 null 时也写 —，
         所以把"AI 关掉"那一支删掉，这条断言照样绿（反向验证 #8 就是这么露的）。
         真正要钉的是"有没有印出一个百分比"—— 那才是那个假数。
         两件事一起查，才算测到了实现的那条路。 */
      if (rep.consSeg.indexOf('—') < 0) return '一致率没写 —：' + rep.consSeg;
      if (/\d+\.\d+%/.test(rep.consSeg)) return '一致性卡里出现了百分比：' + rep.consSeg;
      return true;
    });
  t('报告页关掉 AI 后没有凭空出现的「100.0%」（改判恒为 0 造出来的假数）',
    () => (!rep.fake100) || ('出现了 100.0%，位置：' + rep.where));

  /* ─── 回归集：AI 关着不按 AI 判差登记 ─── */
  const reg = await js(`(function(){
    /* 造两个任务对比：T1 开 AI、T2 关 AI，数据集都清空 REG 后各扫一遍。
       用同一个 ws 上的两个任务，保证"差别只来自开关"。 */
    var pair = null;
    for (var a = 0; a < RUNS.length && !pair; a++)
      for (var b = a + 1; b < RUNS.length; b++)
        if ((RUNS[a].wsIdx||0) === (RUNS[b].wsIdx||0)) { pair = [a, b]; break; }
    if (!pair) return { err: '没有共用数据集的任务对' };

    function sweep(ri, en){
      var keepR = state.run, keepW = state.ws;
      /* 只保留这一对任务的历史，其他任务的 REG 先存起来再还原，
         免得"AI 开着的别的任务"把数字带进来 */
      var backup = REG; REG = {};
      state.run = ri; state.ws = RUNS[ri].wsIdx === undefined ? 0 : RUNS[ri].wsIdx;
      setJudgeCfg('enabled', en);
      regSweepAI();
      var n = Object.keys(REG).filter(function(k){ return k.split('|')[0] === String(ri); }).length;
      state.run = keepR; state.ws = keepW; REG = backup;
      return n;
    }
    var nOn = sweep(pair[0], true);
    var nOff = sweep(pair[1], false);
    var nOff2 = sweep(pair[1], true);
    return { A: pair[0], B: pair[1], nOn: nOn, nOff: nOff, nOff2: nOff2 };
  })()`);
  t('【前提】AI 开着时 regSweepAI 确实会登记（否则"关掉不登记"测不出来）',
    () => (!reg.err && reg.nOn > 0) || (reg.err || ('AI 开着也只登记了 ' + reg.nOn + ' 条')));
  t('AI 关着时 regSweepAI 不按 AI 判差登记回归集',
    () => (!reg.err && reg.nOff === 0) || ('登记了 ' + reg.nOff + ' 条'));
  t('同一个任务重新开 AI 后又能登记（不是把逻辑写死成永不登记）',
    () => (!reg.err && reg.nOff2 > 0)
      || ('重开后只登记 ' + reg.nOff2 + ' 条。若为 0，说明不是"按开关判断"，而是坏了'));

  /* ─── 9. 开关必须问"被问的那个任务"，不是"当前打开的那个" ───
     aiEnabledOf(ri) 如果写死成 judgeCfgOf()（读 state.run），
     在 regSweepAI 的循环里**看不出问题**：循环体正好把 state.run 设成了 ri，
     两个值总是相等 —— 反向验证 #15 实测 0 项报警，就是这个原因。
     真正会分叉的场景只有一个：state.run ≠ runIdx 时问 aiOf(row, runIdx)。
     所以必须**造出这个场景**：A 开 AI、B 关 AI（共用同一份数据），
     站在 A 里问 B 的那一条，答案必须按 B 的开关算。 */
  const whichOne = await js(`(function(){
    var pair = null;
    for (var a = 0; a < RUNS.length && !pair; a++)
      for (var b = a + 1; b < RUNS.length; b++)
        if ((RUNS[a].wsIdx||0) === (RUNS[b].wsIdx||0)) { pair = [a, b]; break; }
    if (!pair) return { err: '没有共用数据集的任务对' };
    var A = pair[0], B = pair[1];
    var wi = RUNS[A].wsIdx === undefined ? 0 : RUNS[A].wsIdx;
    var w = WS[wi];
    var row = w.rows.filter(function(r){ return !!r.ai; })[0];
    if (!row) return { err: '这一对任务的数据集里没有带 AI 种子的样本' };

    /* 站在 A（开）里，问 B（关）：必须 null */
    state.run = A; state.ws = wi;
    setJudgeCfg('enabled', true);
    openRun(B); setJudgeCfg('enabled', false);
    state.run = A;                       /* 回到 A，让 state.run ≠ B */
    var aiForB = aiOf(row, B);
    var aiForA = aiOf(row, A);
    var enabledA = aiEnabledOf(A), enabledB = aiEnabledOf(B);
    openRun(B);
    return { A: A, B: B, rowId: row.id,
             aiForA: !!aiForA, aiForB: !!aiForB,
             enabledA: enabledA, enabledB: enabledB,
             split: (A !== B) };
  })()`);
  t('【前提】存在"共用数据、一个开 AI 一个关 AI"的两个任务（否则问错任务测不出来）',
    () => (!whichOne.err && whichOne.split && whichOne.enabledA && !whichOne.enabledB)
      || (whichOne.err || ('A 开=' + whichOne.enabledA + ' B 关=' + !whichOne.enabledB)));
  t('站在开 AI 的任务里问关 AI 的那个任务，aiOf 必须返 null（问的是被问的任务）',
    () => (!whichOne.err && whichOne.aiForA === true && whichOne.aiForB === false)
      || ('aiOf(row,' + whichOne.A + ')=' + whichOne.aiForA
        + '  aiOf(row,' + whichOne.B + ')=' + whichOne.aiForB
        + '。若 B 也返回了值，说明开关读的是"当前打开的任务"而不是传入的任务号'));

  /* ─── 标注员视角也走同一套列 ─── */
  const worker = await js(`(function(){
    state.run = ${RI};
    setJudgeCfg('enabled', false);
    previewAsWorker();
    var ths = [].slice.call(document.querySelectorAll('.atwrap thead th'))
      .map(function(e){ return e.textContent.trim(); });
    var hasAI = ths.some(function(s){ return s.indexOf('AI') >= 0; });
    setRole('admin');
    return { ths: ths, hasAI: hasAI };
  })()`);
  t('标注员视角也看不到 AI 列（同一套 viewCols，不是各画一份）',
    () => (!worker.hasAI) || ('标注员表头：' + JSON.stringify(worker.ths)));

  /* ─── 10. 维度单选不能被开关影响 ───
     这是我在看截图时差点误判的一条：两张图里同一行「提示词遵循」的选中项
     看起来不一样，我以为 AI 关掉后把维度判定也清掉了。
     实际是**两栏并排**，我看的是右边那一栏。数据层和 DOM 层各量一遍都对不上才叫问题。
     既然"看起来像"能骗过我一次，就该有一条断言把它钉死：
     开关前后，同一条样本每个维度的选中项必须逐字相同。 */
  const dims = await js(`(function(){
    state.run = ${RI};
    var w = WS[RUNS[${RI}].wsIdx === undefined ? 0 : RUNS[${RI}].wsIdx];
    var row = w.rows[0];
    var read = function(){
      var tr = document.querySelectorAll('.atwrap tbody tr')[0];
      if (!tr) return null;
      return [].slice.call(tr.querySelectorAll('.dvb-blk')).map(function(b){
        var nm = b.querySelector('.nm');
        var on = b.querySelector('.dvb-opt.on span');
        return (nm ? nm.textContent.trim() : '?') + '=' + (on ? on.textContent.trim() : '未选');
      });
    };
    setJudgeCfg('enabled', true); go('annotate'); render();
    var onState = read();
    var dataOn = (row.dims || []).map(function(d){ return d.n + ':' + (d.g || d.o); }).join('|');
    setJudgeCfg('enabled', false); render();
    var offState = read();
    var dataOff = (row.dims || []).map(function(d){ return d.n + ':' + (d.g || d.o); }).join('|');
    return { on: onState, off: offState, dataOn: dataOn, dataOff: dataOff,
             rows: document.querySelectorAll('.atwrap tbody tr').length };
  })()`);
  t('【前提】标注台第一行确实渲染出了维度单选（否则下面两条比的是空数组）',
    () => (dims.on && dims.on.length > 0) || ('读到 ' + JSON.stringify(dims.on)));
  t('开关 AI 前后，每个维度的选中项逐字相同（维度判定不归 AI 开关管）',
    () => {
      if (!dims.on || !dims.off) return '有一侧没读到';
      var a = dims.on.join('|'), b = dims.off.join('|');
      if (a !== b) return '开：' + a + '　关：' + b;
      return true;
    });
  t('开关 AI 前后，维度数据本身也没被改写（不是只改了渲染）',
    () => (dims.dataOn === dims.dataOff) || ('开：' + dims.dataOn + '　关：' + dims.dataOff));

  console.log('\n=== ' + (fails ? ('失败 ' + fails + ' 项') : '全部通过') + ' ===');
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
