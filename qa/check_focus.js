/* 专注模式 + 大图查看器：量真实几何 + 验证交互 */
const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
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
const PORT = 9900 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-fx-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));
(async () => {
  let tabs = null;
  for (let i = 0; i < 60; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description); return r.result.value; };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');

  for (const [W, H] of [[1440, 900], [1920, 1080], [1280, 800]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(680);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(300);
      var H=function(s){var e=document.querySelector(s);return e?Math.round(e.getBoundingClientRect().height):0;};
      var before = { atwrap:H('.atwrap'), rowH:H('.at tbody tr.rmain'),
                     chrome: ['page-head','rail','purpose','wschips','cfgline','toolbar']
                       .map(function(c){return H('.'+c);}).reduce(function(a,b){return a+b;},0) };

      /* 进专注模式 */
      enterFocus(); await w(320);
      var after = { atwrap:H('.atwrap'), rowH:H('.at tbody tr.rmain'),
                    fxbarH:H('.fxbar'), hasClass:document.body.classList.contains('focus'),
                    navHidden: !document.querySelector('.sb') || getComputedStyle(document.querySelector('.sb')).display==='none',
                    headHidden: getComputedStyle(document.querySelector('.page-head')).display==='none',
                    railHidden: getComputedStyle(document.querySelector('.rail')).display==='none',
                    purposeHidden: getComputedStyle(document.querySelector('.purpose')).display==='none' };

      /* 收起维度块，看能放多少条 */
      var btn=document.querySelector('.thfold'); if(btn){btn.click(); await w(250);}
      var folded = { rowH:H('.at tbody tr.rmain'), atwrap:H('.atwrap') };
      var perScreen = Math.floor(folded.atwrap / folded.rowH);

      /* 退出 */
      exitFocus(); await w(300);
      var back = { atwrap:H('.atwrap'), hasClass:document.body.classList.contains('focus'),
                   navBack: !document.querySelector('.sb') || getComputedStyle(document.querySelector('.sb')).display!=='none' };
      return { W:${W}, H:${H}, before:before, after:after, folded:folded,
               perScreenFolded:perScreen,
               perScreenOpen: Math.floor(after.atwrap / after.rowH),
               back:back,
               over: document.documentElement.scrollWidth > window.innerWidth + 1 };
    })()`);
    console.log(JSON.stringify(r));
    if (W === 1440) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(__dirname, 'shots', 'focus-' + W + '.png'), Buffer.from(shot.data, 'base64'));
    }
  }

  /* 大图查看器 */
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(680);
  const lb = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
    state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(300);
    var o={};
    var thw=document.querySelector('.thw');
    o.hasThw=!!thw;
    thw.click(); await w(250);
    var box=document.getElementById('lbx');
    o.opened=box.classList.contains('on');
    o.title=(document.getElementById('lbNm')||{}).textContent;
    o.promptLen=((document.getElementById('lbP')||{}).textContent||'').length;
    o.counter=(document.getElementById('lbI')||{}).textContent;
    o.nThumbs=document.querySelectorAll('.lbx-tb').length;
    o.activeThumb=document.querySelectorAll('.lbx-tb.on').length;
    o.hasSvg=!!document.querySelector('#lbImg svg');
    o.imgBox=(function(){var e=document.getElementById('lbImg').getBoundingClientRect();
      return {w:Math.round(e.width),h:Math.round(e.height)};})();
    o.drawerNotOpened=!document.getElementById('drawer').classList.contains('on');

    /* 切到第 3 张 */
    var tbs=document.querySelectorAll('.lbx-tb'); tbs[2].click(); await w(200);
    o.afterSwitchCounter=(document.getElementById('lbI')||{}).textContent;

    /* 滚轮放大 */
    var stage=document.getElementById('lbStage');
    var ev=new WheelEvent('wheel',{deltaY:-100,clientX:700,clientY:450,bubbles:true,cancelable:true});
    stage.dispatchEvent(ev); await w(150);
    o.zoomAfterWheel=(document.getElementById('lbZoom')||{}).textContent;
    o.transform=document.getElementById('lbImg').style.transform;

    /* Esc 关闭 */
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); await w(200);
    o.closedByEsc=!box.classList.contains('on');
    return o;})()`);
  console.log('LBX ' + JSON.stringify(lb));

  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
