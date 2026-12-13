/* 导入页拖拽：可见性体检 —— 能不能一眼看出"可以拖"
   node .qa/check_upload.js */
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
const OUT = path.resolve(__dirname, 'shots');
const PORT = 9800 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-up-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url }); await sleep(700);
  const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
    setRole('admin'); go('import'); await w(360);
    var dz = document.getElementById('impDrop');
    if (!dz) return { noDropZone:true };
    var cs = getComputedStyle(dz);
    var ic = dz.querySelector('.drop-ic');
    var btn = dz.querySelector('.drop-act .btn');
    var t = dz.querySelector('.drop-t');
    /* 拖拽功能本身是否绑好 */
    var hasDragOver = /impOver/.test(dz.getAttribute('ondragover') || '');
    var hasDrop = /impDrop/.test(dz.getAttribute('ondrop') || '');
    /* 模拟一次真实拖入：构造带 Files 的 dataTransfer */
    var fired = {enter:false, over:false};
    var dt = new DataTransfer();
    try { dt.items.add(new File(['a,b'], 'x.csv', {type:'text/csv'})); } catch(e){}
    document.dispatchEvent(new DragEvent('dragenter', {bubbles:true, dataTransfer:dt}));
    await w(120);
    var bodyLit = document.body.classList.contains('dragging');
    dz.dispatchEvent(new DragEvent('dragover', {bubbles:true, cancelable:true, dataTransfer:dt}));
    await w(80);
    var boxLit = dz.classList.contains('over');
    var boxBg = getComputedStyle(dz).backgroundColor;
    return {
      W:1440,
      hasDragOver:hasDragOver, hasDrop:hasDrop,
      bodyLitOnEnter:bodyLit, boxLitOnOver:boxLit, boxBgOnOver:boxBg,
      /* 视觉信号：边框是不是虚线、有没有"拖"字样、图标多大、按钮多显眼 */
      borderStyle:cs.borderStyle, borderColor:cs.borderColor, borderWidth:cs.borderWidth,
      bg:cs.backgroundColor, cursor:cs.cursor,
      iconBox: ic ? {w:Math.round(ic.getBoundingClientRect().width), h:Math.round(ic.getBoundingClientRect().height)} : null,
      titleText: t ? t.textContent.trim() : '',
      btnText: btn ? btn.textContent.trim() : '',
      btnIsPrimary: btn ? btn.classList.contains('pri') : false,
      /* 拖拽提示字是否可见（不是 display:none） */
      dzTipVisible: (function(){var e=document.querySelector('.dz-tip');if(!e)return false;
        var s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&e.getBoundingClientRect().height>4;})(),
      dzTipText: (function(){var e=document.querySelector('.dz-tip');return e?e.textContent.trim().slice(0,50):'';})(),
      /* 表头上每一格的拖拽提示 */
      thDropHints: document.querySelectorAll('.h-dr').length,
      thDropZones: document.querySelectorAll('.h-dz').length
    };})()`);
  console.log(JSON.stringify(r, null, 1));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 'upload-before.png'), Buffer.from(shot.data, 'base64'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
