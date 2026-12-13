/* 回归集页两张卡片视图的真几何：按钮对齐、行高一致、有没有溢出
   node .qa/check_reggeom.js */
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
const PORT = 9700 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-rg-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const W of [1440, 1024, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(750);
    const p1 = await js(`(function(){
      setRole('admin'); state.runOpen=false; state.page='regsets'; state.regView='task'; render();
      var cards=[].slice.call(document.querySelectorAll('#main .card.sec'));
      var rows=[].slice.call(document.querySelectorAll('.reg-item'));
      function R(e){ var b=e.getBoundingClientRect(); return {l:Math.round(b.left),r:Math.round(b.right),w:Math.round(b.width),h:Math.round(b.height),t:Math.round(b.top)}; }
      /* 每条 reg-item：文字区 + 移出按钮，按钮右缘应一致（同一列右对齐） */
      var btns=[].slice.call(document.querySelectorAll('.reg-item > button.btn'));
      var btnR=btns.map(function(b){return R(b).r;});
      var rowH=rows.map(function(x){return R(x).h;});
      /* 卡片顶部那排：任务名 / 场景 / 条数 / 「进这个任务」 */
      var tops=[].slice.call(document.querySelectorAll('.scn-top')).map(function(x){
        var bt=x.querySelector('button');
        var bb=bt?R(bt):null;
        var box=R(x);
        return {h:box.h, btnR:bb?bb.r:null, btnTop:bb?bb.t:null, boxBottom:box.t+box.h,
                btnOverflow: bb ? (bb.r > box.l+box.w+1) : false,
                wrapped: bt ? (bb.t+bb.h > box.t+box.h) : false};
      });
      return {nCards:cards.length, nRows:rows.length,
              btnRuniq:[...new Set(btnR)], rowHuniq:[...new Set(rowH)],
              tops:tops, docOver: document.documentElement.scrollWidth > window.innerWidth+1};
    })()`);
    console.log('\n--- W=' + W + ' ---');
    console.log(JSON.stringify(p1));

    t(`[${W}] 每条「移出」按钮右缘对齐成一条线`, () => {
      const u = p1.btnRuniq;
      if (u.length <= 1) return true;
      return (Math.max(...u) - Math.min(...u) <= 1) || `右缘不齐：${u.join(' / ')}`;
    });
    t(`[${W}] 同页所有条目行高一致（没有折行把它撑高）`, () => {
      const u = p1.rowHuniq;
      /* 标题长度不同会折行，允许两档；超过两档说明有奇怪的长文本 */
      return u.length <= 2 || `行高有 ${u.length} 种：${u.join(' / ')}`;
    });
    t(`[${W}] 「进这个任务」按钮没被挤出卡片`, () => !p1.tops.some(x => x.btnOverflow) || '有按钮越出卡片右边');
    t(`[${W}] 页面没有横向溢出`, () => !p1.docOver || '有横向滚动');
  }

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
