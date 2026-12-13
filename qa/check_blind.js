/* 盲测态视觉核对：不靠肉眼看图，直接量「该藏的藏了没、该灰的灰了没」。 */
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
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9200 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless','--disable-gpu','--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-bc' + PORT), 'about:blank'], { stdio: 'ignore' });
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

    /* v40 守卫：没选任务时 go('annotate') 会被拦回任务列表。
       这条脚本量的是标注台的表头与底栏，被拦下来就全都量不到。 */
    await js(`(function(){ setRole('admin'); state.run=0; state.runOpen=true; state.ws=RUNS[0].wsIdx; return 1; })()`);
    const off = await js(`(function(){ setRole('admin'); go('annotate');
      var th=[].filter.call(document.querySelectorAll('.at thead th'),function(x){return /AI 初判/.test(x.textContent);}).length;
      var seg=[].find.call(document.querySelectorAll('.seg button'),function(b){return /争议项/.test(b.textContent);});
      var foot=(document.querySelector('.afoot')||{}).textContent||'';
      return {aiCol:th, disputeDisabled:!!(seg&&seg.disabled), hasRate:/非盲一致率/.test(foot)};})()`);

    await js(`(function(){ toggleBlind(0); return 1; })()`);
    await sleep(200);
    const on = await js(`(function(){
      var th=[].filter.call(document.querySelectorAll('.at thead th'),function(x){return /AI 初判/.test(x.textContent);}).length;
      var seg=[].find.call(document.querySelectorAll('.seg button'),function(b){return /争议项/.test(b.textContent);});
      var cs=seg?getComputedStyle(seg):null;
      var foot=(document.querySelector('.afoot')||{}).textContent||'';
      var cfg=(document.querySelector('.cfgline')||{}).textContent||'';
      var bodyW=document.documentElement.scrollWidth, winW=window.innerWidth;
      return {aiCol:th, disputeDisabled:!!(seg&&seg.disabled), disputeOpacity:cs?cs.opacity:null,
              hasRate:/非盲一致率/.test(foot), blindWordInFoot:/盲测中/.test(foot),
              cfgSaysNoVerdict:/裁决暂不可用/.test(cfg), hScroll:bodyW>winW+1};})()`);

    await js(`(function(){ toggleBlind(0); go('annotate'); return 1; })()`);
    await sleep(160);
    const back = await js(`(function(){
      var th=[].filter.call(document.querySelectorAll('.at thead th'),function(x){return /AI 初判/.test(x.textContent);}).length;
      var seg=[].find.call(document.querySelectorAll('.seg button'),function(b){return /争议项/.test(b.textContent);});
      return {aiCol:th, disputeDisabled:!!(seg&&seg.disabled)};})()`);

    const bad = [];
    if (off.aiCol !== 1) bad.push('关闭时应有 AI 列');
    if (off.disputeDisabled) bad.push('关闭时争议项不该禁用');
    if (!off.hasRate) bad.push('关闭时应显示非盲一致率');
    if (on.aiCol !== 0) bad.push('开启时 AI 列没藏');
    if (!on.disputeDisabled) bad.push('开启时争议项没禁用');
    if (on.disputeOpacity && parseFloat(on.disputeOpacity) > 0.6) bad.push('禁用态不够灰：' + on.disputeOpacity);
    if (on.hasRate) bad.push('开启时还在给一致率数字');
    if (!on.blindWordInFoot) bad.push('开启时底部没说盲测中');
    if (!on.cfgSaysNoVerdict) bad.push('开启时配置行没说裁决不可用');
    if (on.hScroll) bad.push('页面横向溢出');
    if (back.aiCol !== 1) bad.push('恢复后 AI 列没回来');
    if (back.disputeDisabled) bad.push('恢复后争议项还是禁用');

    console.log(JSON.stringify({ W, off, on, back, result: bad.length ? bad.join(' / ') : 'OK' }));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
