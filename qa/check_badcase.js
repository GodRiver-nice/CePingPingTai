/* 步 4 真浏览器核对：Badcase 两个视图。
   要验的几件事，光看 DOM 在不在不够：
     · 两个视图是不是真的两套内容（不是同一份换了排序）
     · 「本次任务」只出现当前任务的 badcase，别的任务不能漏进来
     · 「场景汇总」跨任务归并是否真归并（条数变少、标出跨几个任务）
     · 场景层有没有操作按钮（只读＝不该能改）；点来源能跳回原任务
     · 各档宽度无横向溢出、卡片不被压成一条线
   另：Agent / 结构化样本没有图，要确认它们不是空白卡。 */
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
const PORT = 9800 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-bc2' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b)));
}).on('error', rej));

(async () => {
  let tabs = null;
  for (let i = 0; i < 60; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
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

  for (const [W, H] of [[1440, 900], [1024, 768], [390, 780]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(700);

    /* ① 本次任务视图：图像任务（run 0）
       判定即入集之后，条数不再是"写死的 4 条"——它由真实判定结果算出来。
       所以判据换成三件硬事：卡片数与 bcaseOfRun 一致、状态与规则一致、
       AI 初判的差样本也在回归集里（规则反转过一次：AI 初判也算入集），
       只是徽章上要标出"这是模型先判的、人还没确认"，且**有**「移出」按钮
       ——它在集里，人当然能把它移出去。 */
    const runV = await js(`(function(){
      setRole('admin'); RUNS.forEach(function(r){r.blind=false;});
      localStorage.removeItem('eval_reg'); REG={};
      regSweepAI();
      openRun(0); go('badcase');
      state.bcView='run'; render();
      var cards=document.querySelectorAll('.bc');
      var rows=[].map.call(document.querySelectorAll('.bc-row'),function(x){return x.textContent.trim();});
      var want=bcaseOfRun(0).length;
      var aiOnes=[].filter.call(cards,function(c){
        var bd=c.querySelector('.bc-badge');
        return bd && /模型判的/.test(bd.textContent);});
      var aiHasOut=aiOnes.every(function(c){
        var b=c.querySelector('.bc-f .btn');
        return b && /移出/.test(b.textContent);});
      var aiAllIn=aiOnes.every(function(c){
        return !/待人工判|还没进/.test((c.querySelector('.bc-badge')||{}).textContent||'');});
      var seg=[].map.call(document.querySelectorAll('.bcbar .seg button'),function(b){return {t:b.textContent.trim(),on:b.classList.contains('on')};});
      var hint=(document.querySelector('.bcbar .hint')||{}).textContent||'';
      var chips=[].map.call(document.querySelectorAll('.chip'),function(x){return x.textContent.trim();});
      return {cards:cards.length, want:want, rows:rows, seg:seg, hint:hint, chips:chips,
              aiCount:aiOnes.length, aiHasOut:aiHasOut, aiAllIn:aiAllIn,
              /* v47 改判据：原来查的是「页头有没有 .btn.pri」，
                 但那句话真正要防的是 v38 撤掉的「全部加入回归集」批量入口回来。
                 用「有没有主按钮」当判据太宽了 —— v47 给这一页加了
                 「回标注台修」主按钮（这一页原本一个主动作都没有，
                 用户看到 3 张差样本不知道该干什么），按旧判据会被误杀。
                 **判据要跟着意图走，不是跟着当时的实现走**：
                 现在直接查文案，批量入口回来才报。 */
              hasAllBtn: [...document.querySelectorAll('.page-head .btn.pri, .page-head .btn')]
                .some(b => /全部加入/.test(b.textContent)),
              headPri: [...document.querySelectorAll('.page-head .btn.pri')]
                .map(b => b.textContent.trim()),
              titles:[].map.call(document.querySelectorAll('.bc-t'),function(x){return x.textContent.trim();})};})()`);

    /* ② 判一条差 → 自动入集 → 按钮变成「移出」；再点移出 → 变「恢复」；
          再判一次差 → 仍是 out（退出制的核心性质） */
    const regClick = await js(`(function(){
      var row=WS[0].rows.find(function(r){return !isBadVerdict(r);});
      judge(row.id,'bad');
      state.bcView='run'; render();
      var k=regKey(0,row.id);
      var card=[].find.call(document.querySelectorAll('.bc'),function(c){
        return (c.querySelector('.bc-row')||{}).textContent===row.id;});
      var afterJudge=card?card.querySelector('.bc-f .btn').textContent.trim():'(没按钮)';
      var badge=card?(card.querySelector('.bc-badge')||{}).textContent:'';
      var inData=!!(REG[k]&&REG[k].st==='in');
      card.querySelector('.bc-f .btn').click();
      var card2=[].find.call(document.querySelectorAll('.bc'),function(c){
        return (c.querySelector('.bc-row')||{}).textContent===row.id;});
      var afterOut=card2.querySelector('.bc-f .btn').textContent.trim();
      var stOut=REG[k].st;
      judge(row.id,'bad');
      var stAgain=REG[k].st;
      /* 还原 */
      delete REG[k]; saveReg(); delete state.verdict[row.id];
      state.bcView='run'; render();
      return {rowId:row.id, afterJudge:afterJudge, badge:badge, inData:inData,
              afterOut:afterOut, stOut:stOut, stAgain:stAgain};})()`);

    /* ③ 场景汇总视图：归并是否真归并、有没有跨任务标记、有没有操作按钮 */
    const sceneV = await js(`(function(){
      setBcView('scene');
      var cards=document.querySelectorAll('.scn-card');
      var clRows=document.querySelectorAll('.cl-row');
      var rep=document.querySelectorAll('.cl-n .rep').length;
      var once=document.querySelectorAll('.cl-n .once').length;
      var ro=[].map.call(document.querySelectorAll('.ro'),function(x){return x.textContent.trim();});
      var ops=document.querySelectorAll('.scn-card .btn, .scn-card .vpick, .scn-card .bc-f').length;
      var srcs=document.querySelectorAll('.src').length;
      var totalCl=clRows.length;
      var itemTotal=BCASE.length;
      return {scnCards:cards.length, clusters:totalCl, rep:rep, once:once, ro:ro,
              opBtns:ops, srcBtns:srcs, merged: totalCl < itemTotal};})()`);

    /* ④ 点来源按钮：要能跳回原任务，且切回本次任务视图 */
    const jump = await js(`(function(){
      var btn=document.querySelector('.src');
      if(!btn) return {err:'没有来源按钮'};
      var label=btn.textContent.trim();
      /* 从 onclick 里取出目标行号。**不用正则**：
         这段代码要经过两层字符串（模板字符串 → 远端 eval），
         正则里的反斜杠会被多吃一层，写对了也匹配不上（实测 wantRow=undefined）。
         用 indexOf/slice 取，绕开全部转义问题。 */
      var oc=btn.getAttribute('onclick')||'';
      var a=oc.indexOf("'"), b=oc.lastIndexOf("'");
      var wantRow=(a>=0&&b>a)?oc.slice(a+1,b):null;
      btn.click();
      /* **不自己推下标**。上一版用 rows.findIndex 拿到 wantAt 再和
         state.active 比，结果报「没定位到（active=5）」——但单独跑同一段是过得去的。
         原因：这条脚本前面第 ② 步 judge 过一条样本，行集合变了，
         我推出来的下标和页面实际的下标不是一回事。
         判据要落在**页面上真有的东西**：落地的表格里有没有那一行、
         那一行是不是被标成了 .row-flash（跳转高亮）。
         （注意：这个模板字符串里不能出现反引号，会把字符串提前截断。） */
      var el=wantRow?document.getElementById('row-'+wantRow):null;
      return {label:label, page:state.page, active:state.active, wantRow:wantRow,
              rowOnPage: !!el,
              located: !!el,
              flashed:!!(el&&el.classList.contains('row-flash'))};})()`);

    /* ⑤ Agent 任务（run 2）：没有图，卡片不能是空白，且只出现本任务的 */
    const agentV = await js(`(function(){
      openRun(2); go('badcase'); state.bcView='run'; render();
      var cards=document.querySelectorAll('.bc').length;
      var mono=document.querySelectorAll('.bc-th.mono').length;
      var blankCards=[].filter.call(document.querySelectorAll('.bc'),function(c){
        var th=c.firstElementChild; return !th || th.textContent.trim()==='' && !th.querySelector('svg');}).length;
      var titles=[].map.call(document.querySelectorAll('.bc-t'),function(x){return x.textContent.trim();});
      var rows=[].map.call(document.querySelectorAll('.bc-row'),function(x){return x.textContent.trim();});
      var ids=(WS[RUNS[2].wsIdx].rows||[]).map(function(r){return r.id;});
      var foreign=rows.filter(function(x){return ids.indexOf(x)<0;});
      return {cards:cards, mono:mono, blankCards:blankCards, titles:titles, rows:rows,
              want:bcaseOfRun(2).length, foreign:foreign};})()`);

    /* ⑥ 结构化任务（run 4）：同上 */
    const structV = await js(`(function(){
      openRun(4); go('badcase'); state.bcView='run'; render();
      return {cards:document.querySelectorAll('.bc').length,
              mono:document.querySelectorAll('.bc-th.mono').length,
              rows:[].map.call(document.querySelectorAll('.bc-row'),function(x){return x.textContent.trim();})};})()`);

    /* ⑦ 几何：各档宽度不溢出，卡片不是被压扁 */
    const geo = await js(`(function(){
      state.bcView='scene'; render();
      var hScroll=document.documentElement.scrollWidth>window.innerWidth+1;
      var ns=[].map.call(document.querySelectorAll('.scn-card'),function(c){return Math.round(c.getBoundingClientRect().width);});
      var h=[].map.call(document.querySelectorAll('.scn-card'),function(c){return Math.round(c.getBoundingClientRect().height);});
      var srcOver=[].filter.call(document.querySelectorAll('.src'),function(s){
        return s.getBoundingClientRect().right > window.innerWidth+1;}).length;
      return {hScroll:hScroll, cardW:ns, cardH:h, srcOverflow:srcOver};})()`);

    await js(`(function(){ openRun(0); state.bcView='run'; render(); return 1; })()`);

    const bad = [];
    if (runV.cards !== runV.want) bad.push(`卡片 ${runV.cards} 张，bcaseOfRun 算出 ${runV.want} 条`);
    if (runV.cards === 0) bad.push('任务0 一条 badcase 都没有，判定结果没接进清单');
    if (runV.hasAllBtn) bad.push('页头还留着「全部加入回归集」');
    if (!runV.seg || runV.seg.length !== 3) bad.push('视图切换不是三个（本次任务/回归集/场景汇总）：' + (runV.seg || []).map(x => x.t).join('/'));
    if (!runV.seg.some(x => x.on && x.t === '本次任务')) bad.push('默认没停在本次任务');
    /* 退出制的说法必须写在界面上：判差自动收、判错可移出、移出留痕 */
    if (!/自动收进来/.test(runV.hint)) bad.push('本次任务视图没说"判差的已自动收进来"');
    if (!/移出/.test(runV.hint)) bad.push('本次任务视图没说可以移出');
    if (!runV.chips.some(x => /已移出/.test(x))) bad.push('chips 里没有「已移出」这一档：' + runV.chips.join('/'));
    /* AI 初判为差的样本：在集里、有移出按钮、徽章说清"是模型判的"。
       旧规则下这条反过来（应当不在集里、不该有按钮），规则反转后一起反。 */
    if (runV.aiCount > 0 && !runV.aiHasOut)
      bad.push('AI 初判为差的卡片没有「移出」按钮——它已经在回归集里，人当然能把它移出');
    if (runV.aiCount > 0 && !runV.aiAllIn)
      bad.push('AI 初判为差的卡片还标着「待人工判 / 还没进」——判差即入集，它已经在集里了');

    /* 判定→入集→移出→再判不入，这条链是整个改造的核心，逐步验 */
    if (!/移出/.test(regClick.afterJudge)) bad.push(`判差后按钮应是「移出」，实际「${regClick.afterJudge}」`);
    if (!regClick.inData) bad.push('判差后登记表里没有这条');
    if (!/在回归集/.test(regClick.badge || '')) bad.push('判差后卡片没标「在回归集」');
    if (!/恢复/.test(regClick.afterOut)) bad.push(`移出后按钮应是「恢复」，实际「${regClick.afterOut}」`);
    if (regClick.stOut !== 'out') bad.push(`移出后状态应是 out，实际 ${regClick.stOut}`);
    if (regClick.stAgain !== 'out') bad.push(`移出后再判差竟变回 ${regClick.stAgain}——退出制失效，同一条会被自动带回`);

    if (sceneV.scnCards < 1) bad.push('场景汇总没有卡片');
    if (!sceneV.merged) bad.push('场景层没有归并，只是把条目堆在一起');
    if (sceneV.rep < 1) bad.push('没有标出「跨任务反复出现」');
    if (!sceneV.ro.length || !sceneV.ro.every(x => x === '只读汇总')) bad.push('场景卡没标只读');
    if (sceneV.opBtns !== 0) bad.push('场景层出现了操作按钮（应当只读）：' + sceneV.opBtns);
    if (sceneV.srcBtns < 1) bad.push('场景层没有跳回原任务的入口');

    if (jump.err) bad.push(jump.err);
    /* 点来源之后落在**标注台**，不是「本次任务视图」。
       v45 起 gotoCaseRun 就是这么设计的：场景汇总里能点的样本可能没判过差
       （"同一个问题上一次在哪犯的"），而问题清单只列判过差的，
       跳过去会发现列表里没有它。标注台有全部行，任何样本都在。
       这条断言以前查 `state.bcView==='run'`，那是按老设计写的，
       老设计下它一直红着（v45 备份同样失败），红着没人管就变成了噪音。
       现在改成查**用户真正能看到的东西**：页面是不是标注台、
       那一行是不是被定位并高亮出来了。 */
    else {
      if (jump.page !== 'annotate')
        bad.push(`点来源后应落在标注台，实际落在 ${jump.page}`);
      if (!jump.rowOnPage)
        bad.push(`落在标注台但表格里没有 ${jump.wantRow} 这一行`);
      if (!jump.flashed) bad.push('那一行没高亮标出来，用户看不出是哪一行');
    }

    if (agentV.cards !== agentV.want)
      bad.push(`Agent 任务2 卡片 ${agentV.cards} 张，bcaseOfRun 算出 ${agentV.want} 条`);
    if (agentV.foreign.length) bad.push('Agent 任务2 混进了别的表的行：' + agentV.foreign.join(','));
    if (agentV.mono !== agentV.cards) bad.push('Agent 样本没用文字块占位：' + agentV.mono + '/' + agentV.cards);
    if (agentV.blankCards > 0) bad.push('有 ' + agentV.blankCards + ' 张空白卡');

    if (structV.cards !== 3) bad.push('结构化任务应当 3 条，实际 ' + structV.cards);

    if (geo.hScroll) bad.push('页面横向溢出');
    if (geo.srcOverflow > 0) bad.push('来源按钮被顶出屏幕');
    if (geo.cardW.some(x => x < 200)) bad.push('场景卡被压得太窄：' + geo.cardW.join(','));

    console.log(JSON.stringify({ W, runV, regClick, sceneV, jump, agentV, structV, geo, result: bad.length ? bad.join(' / ') : 'OK' }));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
