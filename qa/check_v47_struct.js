/* v47 结构自查：防止"重排"变成"复制"。
   node .qa/check_v47_struct.js

   为什么必须有这一条：
     report 页重排的第一版把「结论卡」和「指标卡」各输出了两遍
     （切片拼接在 concl.end > iMets 时会整段重复）。
     363 项 jsdom 自查**一条都没报**——因为它们查的是"元素在不在"、
     "文案对不对"，**没有一个查"同一个东西出现了几次"**。
     这类错只有数个数才看得见，而它恰好是最致命的一类：
     页面上多了两张一模一样的卡，用户会以为数据重了。

   所以这里对每一页数关键块的个数，多一个少一个都报。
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
const PORT = 9970 + Math.floor(Math.random() * 25);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;

(async () => {
  const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-v47s-' + PORT), 'about:blank'], { stdio: 'ignore' });
  const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
    let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));
  let tabs = null;
  for (let i = 0; i < 80; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || 'eval fail'); return r.result.value; };

  const t = (name, got, want, extra) => {
    if (got === want) { pass++; console.log(`✓ ${name}`); }
    else { fail++; console.log(`✗ ${name} → ${got}（应为 ${want}）${extra ? ' ' + extra : ''}`); }
  };

  const file = process.argv[2] || '_preview_v47.html';
  const url = 'file:///' + path.resolve(__dirname, file).replace(/\\/g, '/').replace(/^\/+/, '');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  /* ---- 报告页 ---- */
  await send('Page.navigate', { url }); await sleep(1200);
  await js("(function(){setRole('admin');state.runOpen=true;openRun(0);go('report');return 1})()");
  await sleep(900);

  const rep = await js(`(function(){
    var m=document.getElementById('main');
    var mets=m.querySelectorAll('.mets').length;
    var metsInner=m.querySelectorAll('.mets').length ? m.querySelector('.mets').children.length : 0;
    var secs=[].slice.call(m.querySelectorAll('.card.sec'));
    var titles=secs.map(function(s){var h=s.querySelector('.sec-h');return h?h.textContent.replace(/\\?$/,'').trim():'';});
    var conclCount=titles.filter(function(x){return x==='任务结论';}).length;
    var consCount=titles.filter(function(x){return x==='一致性';}).length;
    var metsTop=m.querySelector('.mets')?Math.round(m.querySelector('.mets').getBoundingClientRect().top):-1;
    var conclTop=-1;
    secs.forEach(function(s){var h=s.querySelector('.sec-h');
      if(h&&h.textContent.replace(/\\?$/,'').trim()==='任务结论') conclTop=Math.round(s.getBoundingClientRect().top);});
    var pri=[].slice.call(m.querySelectorAll('.page-head .btn.pri')).map(function(b){return b.textContent.trim();});
    return {mets:mets, metsInner:metsInner, conclCount:conclCount, consCount:consCount,
      titles:titles, metsTop:metsTop, conclTop:conclTop, pri:pri};
  })()`);

  t('报告页：指标卡只出现 1 组', rep.mets, 1);
  t('报告页：指标卡仍是 3 张', rep.metsInner, 3);
  t('报告页：「任务结论」卡只出现 1 次', rep.conclCount, 1, '实际标题：' + rep.titles.join('/'));
  t('报告页：「一致性」卡只出现 1 次', rep.consCount, 1);
  t('报告页：结论卡在指标卡之前', rep.conclTop > 0 && rep.metsTop > 0 && rep.conclTop < rep.metsTop ? 'before' : 'after',
    'before', `concl=${rep.conclTop} mets=${rep.metsTop}`);
  t('报告页：页头只有 1 个主按钮', rep.pri.length, 1, '实际：' + rep.pri.join('/'));
  t('报告页：主按钮是「改判」或「去裁决」，不是导出',
    /改判|去裁决/.test(rep.pri[0] || '') ? 'ok' : 'bad', 'ok', '实际：' + (rep.pri[0] || ''));

  /* ---- 问题清单 ---- */
  await send('Page.navigate', { url }); await sleep(1100);
  await js("(function(){setRole('admin');state.runOpen=true;openRun(0);go('badcase');state.bcView='run';render();return 1})()");
  await sleep(800);

  const bc = await js(`(function(){
    var m=document.getElementById('main');
    var sub=(m.querySelector('.page-head .sub')||{}).textContent||'';
    var pri=[].slice.call(m.querySelectorAll('.btn.pri')).map(function(b){return b.textContent.trim();});
    var headPri=m.querySelectorAll('.page-head .btn.pri').length;
    var segs=m.querySelectorAll('.bcbar .seg button').length;
    var bcbarPri=m.querySelectorAll('.bcbar .btn.pri').length;
    return {sub:sub, pri:pri, headPri:headPri, segs:segs, bcbarPri:bcbarPri};
  })()`);

  t('问题清单：视图切换仍是 3 个（没被加按钮挤掉）', bc.segs, 3);
  t('问题清单：页头只有 1 个主按钮（回标注台修）', bc.headPri, 1, '实际：' + bc.pri.join('/'));
  t('问题清单：视图条里没有塞主按钮（不该和视图切换抢位置）', bc.bcbarPri, 0);
  /* 副标题不该再把说明栏那句话重复一遍 */
  t('问题清单：副标题不再重复说明栏的句子', /自动收进这个任务的回归集|判错了可以移出/.test(bc.sub) ? 'dup' : 'ok', 'ok', '实际：' + bc.sub);

  /* ---- 回归集 ---- */
  await send('Page.navigate', { url }); await sleep(1100);
  await js("(function(){setRole('admin');state.runOpen=false;state.page='regsets';state.regView='task';render();return 1})()");
  await sleep(800);
  const rs = await js(`(function(){
    var m=document.getElementById('main');
    var rows=m.querySelectorAll('table.regsum tbody tr').length;
    var subs=(m.querySelector('.page-head .sub')||{}).textContent||'';
    var pu=m.querySelector('.purpose');
    var puTxt=pu?pu.textContent:'' ;
    return {rows:rows, subs:subs, puTxt:puTxt};
  })()`);
  t('回归集：摘要表仍有数据行', rs.rows > 0 ? 'ok' : 'empty', 'ok');
  t('回归集：说明栏没把「所属那个任务」整句再讲一遍',
    /判为差的样本自动收进/.test(rs.puTxt) ? 'dup' : 'ok', 'ok', '实际：' + rs.puTxt.slice(0, 60));

  console.log(`\n共 ${pass + fail} 项，通过 ${pass}，失败 ${fail}`);
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fail ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
