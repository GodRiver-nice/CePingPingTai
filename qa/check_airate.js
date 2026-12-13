/* AI 准确率口径（A：分母＝人判过的条数）+ 覆盖率必须同时出现
   node .qa/check_airate.js [文件路径]

   这一组断言的核心风险是**口径错但看起来对**：
   · 分母混进未判样本 → 数字偏小，但仍然是 0–100% 的合法数字，肉眼看不出来
   · 忘了覆盖率 → 25 条里 92% 会被读成"模型全量 92% 准"
   所以每条都造**可手算**的数据，断言落在具体数字上，不是"有这个数就行"。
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
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-ar-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  /* ─── 1. 手算口径：4 条样本，2 条人判过（1 条一致 1 条不一致），2 条没判 ───
     正确：rate = 1/2 = 50%，cover = 2/4 = 50%
     错误（分母含未判）：rate = 1/4 = 25%  ← 差一倍，肉眼看不出来 */
  const calc = await js(`(function(){
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;
    function mk(id, aiv, hv){
      var r = {id:id, dims:[]};
      setAI(r, {v:aiv, conf:0.9, model:'测试模型'}, 0);
      if (hv !== undefined) state.verdict[vk(0, id)] = hv;
      return r;
    }
    /* a 一致、b 不一致、c/d 没判 */
    var rows = [mk('QA-1','good','good'), mk('QA-2','bad','good'), mk('QA-3','same'), mk('QA-4','bad')];
    var s = aiStat(rows);
    state.ws = keepWs; state.run = keepRun;
    return s;
  })()`);
  t('准确率分母＝人判过的条数（1 一致 / 2 人判 = 50%，不是 1/4=25%）',
    () => (Math.abs(calc.rate - 50) < 0.01) || ('算出来 ' + calc.rate + '%，期望 50%（若为 25% 则是分母混进了未判样本）'));
  t('覆盖率＝人判过 / AI 判过（2/4 = 50%）',
    () => (Math.abs(calc.cover - 50) < 0.01) || ('算出来 ' + calc.cover + '%，期望 50%'));
  t('分子分母都对：agree=1、checked=2、withAI=4',
    () => (calc.agree === 1 && calc.checked === 2 && calc.withAI === 4)
      || ('agree=' + calc.agree + ' checked=' + calc.checked + ' withAI=' + calc.withAI));

  /* ─── 1b. 覆盖率的分母必须是「AI 判过的条数」，不是「全部样本」───
     上面那条抓不住这个错：那组数据 4 条全都有 AI，rows.length === withAI，
     两种写法算出来一模一样（数据天生不撞车就测不出来）。
     这里造 4 条里只有 2 条有 AI：正确 2/2=100%，写错成 2/4=50%。 */
  const cover2 = await js(`(function(){
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;
    var r1 = {id:'QA-C1', dims:[]}, r2 = {id:'QA-C2', dims:[]};
    var r3 = {id:'QA-C3', dims:[]}, r4 = {id:'QA-C4', dims:[]};   /* 这两条没有 AI */
    setAI(r1, {v:'good', conf:0.9}, 0);
    setAI(r2, {v:'bad',  conf:0.9}, 0);
    state.verdict[vk(0,'QA-C1')] = 'good';
    state.verdict[vk(0,'QA-C2')] = 'bad';
    var s = aiStat([r1,r2,r3,r4]);
    state.ws = keepWs; state.run = keepRun;
    return {cover: s.cover, withAI: s.withAI, total: s.total, rowsLen: 4};
  })()`);
  t('覆盖率分母是「AI 判过的条数」不是「全部样本」（2/2=100%，写错成 2/4=50%）',
    () => (cover2.withAI === 2 && cover2.total === 4 && Math.abs(cover2.cover - 100) < 0.01)
      || ('cover=' + cover2.cover + ' withAI=' + cover2.withAI + ' total=' + cover2.total
        + '，期望 cover=100（分母应是 withAI=2）'));

  /* ─── 2. 完全没人校验时必须是 null，不能是 0 ─── */
  const none = await js(`(function(){
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;
    var r = {id:'QA-N1', dims:[]};
    setAI(r, {v:'good', conf:0.9}, 0);
    var s = aiStat([r]);
    var txt = aiRateTxt(s);
    var note = aiStatNote(s);
    state.ws = keepWs; state.run = keepRun;
    return {rate: s.rate, txt: txt, note: note};
  })()`);
  t('没人校验时准确率是 null 而不是 0（0% 会被读成"模型全错"）',
    () => (none.rate === null) || ('返回了 ' + JSON.stringify(none.rate)));
  t('没人校验时界面文案是「—」，不是「0.0%」',
    () => (none.txt === '—') || ('显示 ' + none.txt + '，期望 —'));
  t('没人校验时说明文字讲清「覆盖了 0 条」和「为什么还没有数」',
    () => {
      /* 不绑死文案。要测的是两件事：说清覆盖了几条、说清为什么没有数。
         原来写死「还没校验 / 出不来」，改个措辞就红——那是断言写错了，
         不是实现错了（断言要能失败，但别绑死文案）。 */
      const saysZero = /0\s*\/\s*\d+/.test(none.note);
      const saysWhy = /算不出|出不来|没有|暂无/.test(none.note);
      return (saysZero && saysWhy) || ('说明里缺信息：' + none.note
        + '（覆盖 0 条？' + saysZero + ' 说明原因？' + saysWhy + '）');
    });

  /* ─── 3. 覆盖率低时必须带警示 ─── */
  const low = await js(`(function(){
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;
    var rows = [];
    for (var i = 0; i < 10; i++){
      var r = {id:'QA-L'+i, dims:[]};
      setAI(r, {v:'good', conf:0.9}, 0);
      /* 只判前 2 条 */
      if (i < 2) state.verdict[vk(0, 'QA-L'+i)] = 'good';
      rows.push(r);
    }
    var s = aiStat(rows);
    var note = aiStatNote(s);
    state.ws = keepWs; state.run = keepRun;
    return {cover: s.cover, note: note};
  })()`);
  t('覆盖率 20% 时说明里明确提示「仅作参考」',
    () => (low.note.indexOf('参考') >= 0) || ('说明里没有提醒：' + low.note));

  /* ─── 4. 按模型拆：两个模型不能混在一个数里 ─── */
  const byModel = await js(`(function(){
    var keepWs = state.ws, keepRun = state.run;
    state.ws = 0; state.run = 0;
    /* 模型 A 判 2 条全对；模型 B 判 2 条全错 */
    var r1 = {id:'QA-M1', dims:[]}, r2 = {id:'QA-M2', dims:[]};
    var r3 = {id:'QA-M3', dims:[]}, r4 = {id:'QA-M4', dims:[]};
    setAI(r1, {v:'good', conf:0.9, model:'模型A'}, 0);
    setAI(r2, {v:'bad',  conf:0.9, model:'模型A'}, 0);
    setAI(r3, {v:'good', conf:0.9, model:'模型B'}, 0);
    setAI(r4, {v:'bad',  conf:0.9, model:'模型B'}, 0);
    state.verdict[vk(0,'QA-M1')] = 'good';   /* A 对 */
    state.verdict[vk(0,'QA-M2')] = 'bad';    /* A 对 */
    state.verdict[vk(0,'QA-M3')] = 'bad';    /* B 错 */
    state.verdict[vk(0,'QA-M4')] = 'good';   /* B 错 */
    var s = aiStat([r1,r2,r3,r4]);
    state.ws = keepWs; state.run = keepRun;
    return {perModel: s.perModel, rate: s.rate};
  })()`);
  t('按模型拆开统计：模型A = 2/2 全对，模型B = 0/2 全错',
    () => (byModel.perModel['模型A'] && byModel.perModel['模型A'].agree === 2
        && byModel.perModel['模型B'] && byModel.perModel['模型B'].agree === 0)
      || ('拆出来：' + JSON.stringify(byModel.perModel)));
  t('混算总准确率 50%（如果只给总数，A 和 B 的差异就看不见了）',
    () => (Math.abs(byModel.rate - 50) < 0.01) || ('总准确率 ' + byModel.rate));

  /* ─── 5. 界面上真的出现了这两处 ─── */
  const ui = await js(`(function(){
    state.runOpen = true; openRun(0);
    go('annotate');
    var foot = document.querySelector('.afoot');
    var at = foot ? foot.textContent.replace(/\\s+/g,' ') : '';
    go('report');
    var cards = [].slice.call(document.querySelectorAll('.card.sec'));
    var q = cards.filter(function(c){
      var h = c.querySelector('.sec-h');
      return h && h.textContent.trim() === 'AI 判定质量';
    })[0];
    var qt = q ? q.textContent.replace(/\\s+/g,' ') : '';
    /* 报告页一致性卡也还在（没被这张新卡挤掉） */
    var cons = cards.filter(function(c){
      var h = c.querySelector('.sec-h');
      return h && h.textContent.trim() === '一致性';
    })[0];
    return { afoot: at, hasQ: !!q, qtext: qt.slice(0, 260), hasCons: !!cons };
  })()`);
  t('标注台底部出现「AI 准确率」并带 x/y 明细',
    () => (ui.afoot.indexOf('AI 准确率') >= 0 && /\d+\/\d+/.test(ui.afoot))
      || ('底部文字：' + ui.afoot));
  t('标注台底部同时显示覆盖率信息（不是只给一个百分比）',
    () => (ui.afoot.indexOf('人校验了') >= 0) || ('底部文字：' + ui.afoot));
  t('报告页出现「AI 判定质量」卡',
    () => (ui.hasQ === true) || ('没找到这张卡。页上卡片：' + ui.qtext));
  t('AI 判定质量卡里同时给出准确率与覆盖率两个数',
    () => (ui.qtext.indexOf('AI 准确率') >= 0 && ui.qtext.indexOf('覆盖率') >= 0)
      || ('卡内文字：' + ui.qtext));
  t('一致性卡仍在（新卡是新增，不是替换）',
    () => (ui.hasCons === true) || '一致性卡被挤掉了');

  console.log('\n=== ' + (fails ? ('失败 ' + fails + ' 项') : '全部通过') + ' ===');
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
