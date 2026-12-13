/* 步 3 真浏览器核对：任务结论 / 一致性两块在真排版下的样子。
   不只查 DOM 在不在，要量：
     · 两块是不是真的两个独立卡片（top 不同、各自有边框）
     · 裁决按钮点下去，结论与历史是否真变（不是只改了个 class）
     · 盲测时按钮是否真的没了（querySelector 为空），以及原因是否写在界面上
     · 各档宽度有没有横向溢出、按钮有没有被压成两行贴边
   为什么不能只信 jsdom：display:flex + wrap 在窄屏会把按钮顶出容器，
   jsdom 不做布局，永远量不出来。 */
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
const PORT = 9400 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-vd' + PORT), 'about:blank'], { stdio: 'ignore' });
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

    /* ① 干净态：一个已裁决的任务，量两块卡片的位置关系 */
    const base = await js(`(function(){
      setRole('admin'); RUNS.forEach(function(r){r.blind=false;}); openRun(0); go('report');
      var secs=[].map.call(document.querySelectorAll('.card.sec'),function(x){return x;});
      /* 标题可能挂名词解释角标，textContent 会变成「任务结论?」，
         所以用前缀匹配，不能用等值 */
      function find(t){for(var i=0;i<secs.length;i++){var h=secs[i].querySelector('.sec-h');if(h&&h.textContent.indexOf(t)===0)return secs[i];}return null;}
      var cv=find('任务结论'), cc=find('一致性');
      var bv=cv?cv.getBoundingClientRect():null, bc=cc?cc.getBoundingClientRect():null;
      /* 指标卡里不能再出现一致率——它已经独立成块，两处各说一遍会让数字被当结论读 */
      var metL=[].map.call(document.querySelectorAll('.met-l'),function(x){return x.textContent.trim();});
      var picks=[].map.call(document.querySelectorAll('.vpick'),function(b){return {t:b.textContent.trim(),on:b.classList.contains('on')};});
      return {hasV:!!cv, hasC:!!cc,
              vTop:bv?Math.round(bv.top):null, cTop:bc?Math.round(bc.top):null,
              vBeforeC: bv&&bc ? bv.top < bc.top : null,
              metHasRate: metL.some(function(x){return /一致率/.test(x);}),
              picks:picks, verdictWord:(cv?cv.textContent:'')};})()`);

    /* ② 点「暂缓」：结论文字和历史条数都要跟着动 */
    const afterClick = await js(`(function(){
      var n0=RUNS[0].history.length;
      var btn=[].find.call(document.querySelectorAll('.vpick'),function(b){return b.textContent.trim()==='暂缓';});
      if(!btn) return {err:'找不到暂缓按钮'};
      btn.click();
      var cv=[].find.call(document.querySelectorAll('.card.sec'),function(x){var h=x.querySelector('.sec-h');return h&&h.textContent.indexOf('任务结论')===0;});
      return {verdict:RUNS[0].verdict, histGrew:RUNS[0].history.length===n0+1,
              shown:(cv?cv.textContent:''), onBtn:[].filter.call(document.querySelectorAll('.vpick'),function(b){return b.classList.contains('on');}).map(function(b){return b.textContent.trim();})};})()`);

    /* ③ 展开改判记录，量列表里有没有出现「理由」字样 */
    const histOpen = await js(`(function(){
      toggleTheHist();
      var ul=document.querySelector('.thist ul');
      var txt=ul?ul.textContent:'';
      var li=ul?ul.querySelectorAll('li').length:0;
      var h=(document.querySelector('.thist-h')||{}).textContent||'';
      return {open:!!ul, li:li, hasWhy:/理由|因为|原因是/.test(txt), head:h.trim()};})()`);

    /* ④ 盲测：按钮必须消失，原因必须写在界面上 */
    const blind = await js(`(function(){
      toggleBlind(0); go('report');
      var cv=[].find.call(document.querySelectorAll('.card.sec'),function(x){var h=x.querySelector('.sec-h');return h&&h.textContent.indexOf('任务结论')===0;});
      var t=cv?cv.textContent:'';
      var seg=[].find.call(document.querySelectorAll('.cgv'),function(x){return x;});
      return {buttons:document.querySelectorAll('.vpick').length,
              saysNoVerdict:/不接受裁决/.test(t),
              saysWhy:/两边/.test(t),
              verdictLeaked:/可上线|需修|暂缓/.test(t),
              cgv:(document.querySelector('.cgv')||{}).textContent||''};})()`);

    /* ⑤ 各种宽度下有没有横向溢出、按钮行有没有被压出容器 */
    const geoSame = await js(`(function(){
      var bodyW=document.documentElement.scrollWidth, winW=window.innerWidth;
      var acts=document.querySelector('.tcon-acts');
      var over=false;
      if(acts){var a=acts.getBoundingClientRect(); over = a.right > window.innerWidth+1;}
      return {hScroll:bodyW>winW+1, actsOverflow:over};})()`);

    await js(`(function(){ toggleBlind(0); openRun(0); go('report'); return 1; })()`);

    const bad = [];
    if (!base.hasV) bad.push('没有任务结论块');
    if (!base.hasC) bad.push('没有一致性块');
    if (base.vBeforeC !== true) bad.push('任务结论没排在一致性前面');
    if (base.vTop !== null && base.cTop !== null && base.vTop === base.cTop) bad.push('两块挤在同一张卡里');
    if (base.metHasRate) bad.push('指标卡里还留着一一致率');
    if (base.picks.length !== 3) bad.push('裁决按钮不是三个：' + base.picks.length);
    if (!base.verdictWord.includes('可上线')) bad.push('初始结论没显示可上线');

    if (afterClick.err) bad.push(afterClick.err);
    else {
      if (afterClick.verdict !== 'hold') bad.push('点暂缓后数据没变：' + afterClick.verdict);
      if (!afterClick.histGrew) bad.push('点了没留改判记录');
      if (!afterClick.shown.includes('暂缓')) bad.push('界面上没跟着变成暂缓');
      if (afterClick.onBtn.length !== 1 || afterClick.onBtn[0] !== '暂缓') bad.push('高亮没切到暂缓：' + afterClick.onBtn.join(','));
    }

    if (!histOpen.open) bad.push('改判记录打不开');
    if (histOpen.li < 2) bad.push('历史条数不对：' + histOpen.li);
    if (histOpen.hasWhy) bad.push('历史里出现了「理由」字样（使用者明确不要）');

    if (blind.buttons !== 0) bad.push('盲测时裁决按钮还在：' + blind.buttons);
    if (!blind.saysNoVerdict) bad.push('盲测时没说不能裁决');
    if (!blind.saysWhy) bad.push('盲测时没解释为什么不能裁决');
    if (blind.verdictLeaked) bad.push('盲测时把原结论漏出来了');

    if (geoSame.hScroll) bad.push('页面横向溢出');
    if (geoSame.actsOverflow) bad.push('裁决按钮被顶出容器');

    console.log(JSON.stringify({ W, base, afterClick, histOpen, blind, geoSame, result: bad.length ? bad.join(' / ') : 'OK' }));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
