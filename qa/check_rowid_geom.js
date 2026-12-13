/* 真浏览器几何验证：序号列里的样本编号**是不是真的看得全**。
   node .qa/check_rowid_geom.js

   为什么必须真浏览器：jsdom 没有布局，`getBoundingClientRect()` 全返回 0，
   `scrollWidth > clientWidth` 也永远相等。自查里那条只能守住"列宽够不够"
   这个数据层的必要条件，**充分条件——渲染出来没被裁——只能在这里量**。

   量的三件事，都落在用户看得见的量上：
   ① 编号没被 ellipsis 裁掉：`scrollWidth <= clientWidth + 1`
   ② 编号右缘没超出单元格右缘（超出＝视觉上被切）
   ③ 序号和编号上下两行、不重叠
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
const PORT = 9800 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-ri-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const W of [1440, 1280, 1024]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(750);
    /* 进任务 3（Agent 表，行 id 形如 A-008，5 个字符）→ 标注台 */
    await js(`(function(){ setRole('admin'); state.runOpen=true; openRun(3); go('annotate'); return 1; })()`);
    await sleep(400);

    const p = await js(`(function(){
      function R(e){ var b=e.getBoundingClientRect(); return {l:Math.round(b.left),r:Math.round(b.right),t:Math.round(b.top),
        b:Math.round(b.bottom),w:Math.round(b.width),h:Math.round(b.height)}; }
      var els=[].slice.call(document.querySelectorAll('#main .at tbody .idx-id'));
      if(!els.length) return {err:'页面上没有 .idx-id 节点（编号没渲染）'};
      var cut=[], over=[], overlap=[], ids=[];
      els.forEach(function(el){
        ids.push((el.textContent||'').trim());
        if(el.scrollWidth > el.clientWidth + 1){
          cut.push((el.textContent||'').trim()+'(内容'+el.scrollWidth+'>盒子'+el.clientWidth+')');
        }
        var td=el.closest('td'), er=R(el), tr=R(td);
        if(er.r > tr.r + 1) over.push((el.textContent||'').trim()+'('+er.r+'>'+tr.r+')');
        var n=td.querySelector('.idx-n');
        if(n){
          var nr=R(n);
          if(nr.w===0||er.w===0){ overlap.push('量到 0 宽'); }
          /* 上下两行：序号底不该压到编号顶 */
          else if(nr.b > er.t + 1){ overlap.push((el.textContent||'').trim()+' 序号底'+nr.b+' > 编号顶'+er.t); }
        }
      });
      var td0 = els[0].closest('td');
      return {n:els.length, cut:cut, over:over, overlap:overlap,
              idsUniq:[...new Set(ids)].length, sample:ids.slice(0,3),
              colW:R(td0).w, rowH:R(els[0].closest('tr')).h,
              docOver: document.documentElement.scrollWidth > window.innerWidth + 1};
    })()`);

    console.log('\n--- W=' + W + ' --- ' + JSON.stringify({ n: p.n, colW: p.colW, rowH: p.rowH, sample: p.sample }));

    t(`[${W}] 每一行都渲染出了编号`, () => p.n > 0 || (p.err || '没有编号节点'));
    t(`[${W}] 编号没被裁掉（scrollWidth 不超 clientWidth）`, () => {
      if (p.err) return p.err;
      return !p.cut.length || `${p.cut.length}/${p.n} 条被裁：${p.cut.slice(0, 3).join('、')}`;
    });
    t(`[${W}] 编号没超出单元格右缘`, () => {
      if (p.err) return p.err;
      return !p.over.length || `${p.over.length}/${p.n} 条超出：${p.over.slice(0, 3).join('、')}`;
    });
    t(`[${W}] 序号和编号上下两行、不重叠`, () => {
      if (p.err) return p.err;
      return !p.overlap.length || `${p.overlap.length} 条重叠：${p.overlap.slice(0, 3).join('、')}`;
    });
    t(`[${W}] 序号列实际宽度 ≥ 52px（64 生效，没被压）`, () => p.colW >= 52 || `实际 ${p.colW}px`);
    t(`[${W}] 编号各不相同（不是所有行都印同一个）`,
      () => (p.idsUniq === p.n) || `${p.n} 行只有 ${p.idsUniq} 种编号`);
    t(`[${W}] 页面没有横向溢出`, () => !p.docOver || '出现横向滚动条');
  }

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
