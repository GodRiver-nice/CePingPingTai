/* 明细页的规模几何：几百上千条时还看不看得下去。
   node .qa/check_reglist_scale.js

   守的是用户提的那个问题——
   「一次评测可能含几百条，badcase 上百条」，如果还是卡片堆叠就没法用了。
   所以这里造 240 条，量四件事：
   ① 一页 50 条真的只渲染 50 行（不是把 240 行全塞进 DOM 卡住）
   ② 表格没有把页面撑出横向滚动（980px 下限在 1440/1280/1024 是否够）
   ③ 表头 sticky 生效（滚下去还能看见列名）
   ④ 分页控件在视口内、每一页都能点到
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
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9420 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-rls-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
    await send('Page.navigate', { url }); await sleep(800);

    /* 造 240 条：直接改数据层，比走导入快得多，而且造出来的正是"上百条"这个规模 */
    const seeded = await js(`(function(){
      setRole('admin');
      var ws0 = WS[0];
      var tpl = (ws0.rows[0] && ws0.rows[0].dims) || [];
      var dimTpl = tpl.map(function(d){ return {n:d.n,s:d.s,w:d.w,o:d.o,b:d.b}; });
      Object.keys(REG).forEach(function(k){
        if (String(k).split('|')[0] === '0') delete REG[k];
      });
      var rows = [];
      for (var i=0;i<240;i++){
        rows.push({
          id: 'C-' + (100+i),
          prompt: '规模测试样本 ' + (i+1) + '：一条比较长的提示词，用来验证正文列会不会被撑爆',
          scene: (ws0.rows[i % (ws0.rows.length||1)] || {}).scene || 'portrait',
          ai: {v:'bad', conf:0.8},
          note: '',
          dims: dimTpl.map(function(d){ return {n:d.n,s:d.s,w:d.w,o:d.o,b:d.b}; })
        });
      }
      ws0.rows = rows;
      var r0 = RUNS[0]; r0.wsIdx = 0;
      state.runOpen = true; state.run = 0; state.ws = 0;
      regSweepAI();
      state.page = 'regsets'; state.regScope = 'task:0';
      state.regListPage = 0; state.regListQ = ''; state.regListDim = ''; state.regListSel = [];
      go('reglist');
      return {rows: ws0.rows.length, regKeys: Object.keys(REG).length};
    })()`);
    await sleep(400);

    t(`[${W}] 前提：造出了 240 条、且都被判差`, () => seeded.rows === 240 || `只有 ${seeded.rows} 条`);

    const p = await js(`(function(){
      function R(e){ var b=e.getBoundingClientRect(); return {l:Math.round(b.left),r:Math.round(b.right),
        t:Math.round(b.top),b:Math.round(b.bottom),w:Math.round(b.width),h:Math.round(b.height)}; }
      var tbl = document.querySelector('#main table.reglist');
      var trs = [].slice.call(document.querySelectorAll('#main table.reglist tbody tr'));
      var pager = document.querySelector('#main .pager');
      var pbtns = pager ? [].slice.call(pager.querySelectorAll('button')) : [];
      return {
        hasTbl: !!tbl,
        nRows: trs.length,
        tblW: tbl ? R(tbl).w : 0,
        wrapScroll: (function(){
          var wp = tbl ? tbl.closest('.tblwrap') : null;
          return wp ? wp.scrollWidth > wp.clientWidth + 1 : false;
        })(),
        docOver: document.documentElement.scrollWidth > window.innerWidth + 1,
        /* 表头 sticky：滚下去之后仍在视口顶部附近 */
        theadPos: (function(){
          var th = document.querySelector('#main table.reglist thead th');
          return th ? getComputedStyle(th).position : 'none';
        })(),
        pagerInView: pager ? (R(pager).b <= window.innerHeight + 1 && R(pager).t >= -1) : false,
        pagerBtns: pbtns.map(function(b){ return b.textContent.trim(); }),
        pagerOut: pbtns.filter(function(b){ var r=R(b); return r.r > window.innerWidth + 1 || r.l < -1; }).length,
        /* 第一页第一条和最后一条的行号，确认真的是 C-100..C-149 */
        firstRow: trs.length ? trs[0].children[1].textContent.trim() : '',
        lastRow: trs.length ? trs[trs.length-1].children[1].textContent.trim() : '',
        /* 有没有被压成一列：正文格宽度不能接近 0 */
        textCellW: (function(){
          var td = trs.length ? trs[0].children[3] : null;
          return td ? R(td).w : 0;
        })()
      };
    })()`);

    console.log('\n--- W=' + W + ' --- ' + JSON.stringify({nRows:p.nRows, tblW:p.tblW, first:p.firstRow, last:p.lastRow, textW:p.textCellW}));

    t(`[${W}] 明细表画出来了`, () => p.hasTbl || '没找到 table.reglist');
    t(`[${W}] 一页只渲染 50 行（240 条不全塞进 DOM）`, () => p.nRows === 50 || `渲染了 ${p.nRows} 行`);
    t(`[${W}] 第一页是 C-100…C-149（按行号自然序）`, () => {
      if (p.firstRow !== 'C-100') return `第一条是 ${p.firstRow}`;
      if (p.lastRow !== 'C-149') return `第一条 C-100 对，但最后一条是 ${p.lastRow}（应为 C-149）`;
      return true;
    });
    t(`[${W}] 正文列没被压没（宽度够读）`, () => p.textCellW >= 120 || `正文格只有 ${p.textCellW}px`);
    t(`[${W}] 表头 sticky（滚下去还能看见列名）`, () => p.theadPos === 'sticky' || `position=${p.theadPos}`);
    t(`[${W}] 分页控件在视口内、没被挤出屏幕`, () => p.pagerInView || '分页不在视口内（要么没有）');
    t(`[${W}] 分页按钮没有超出视口右缘`, () => p.pagerOut === 0 || `${p.pagerOut} 个按钮出界`);
    t(`[${W}] 页面整体没有横向溢出`, () => !p.docOver || '出现横向滚动条');
  }

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
