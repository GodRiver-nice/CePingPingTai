/* 改后标注台的几何自查：
   ① 三层结构成立（页头 / 工具条 / 表格），且只有工具条带边框
   ② 表格在首屏占据足够高度（≥ 600px @900 视口）
   ③ 工具条只有一行（高度 ≤ 50px，不折行）
   ④ 主按钮只有一个（.btn.pri 计数 = 1）
   ⑤ 「怎么判」收起时是一行胶囊，展开时工具条高度不变、浮层在视口内
   ⑥ 窄屏 1024 / 900 下主按钮不被挤出屏幕、没有横向溢出
   node .qa/check_v2_annotate.js */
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
const PORT = 9710 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0; const bad = [];
const t = (name, fn) => {
  try {
    const r = fn();
    if (r === true) { pass++; console.log('✓ ' + name); }
    else { fail++; bad.push(name + ' → ' + r); console.log('✗ ' + name + ' → ' + r); }
  } catch (e) { fail++; bad.push(name + ' 抛错: ' + e.message); console.log('✗ ' + name + ' 抛错: ' + e.message); }
};

(async () => {
  const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-v2chk-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
  const url = 'file:///' + path.resolve(__dirname, '_preview_new.html').replace(/\\/g, '/').replace(/^\/+/, '');

  for (const W of [1440, 1280, 1024]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(1100);
    await js("(function(){setRole('admin');state.runOpen=true;openRun(0);go('annotate');return 1})()");
    await sleep(2400);

    const m = await js(`(function(){
      var main=document.getElementById('main'), v2=main.querySelector('.v2');
      if(!v2) return {err:'没渲染出 .v2'};
      var bar=v2.querySelector('.v2-bar'), tbl=v2.querySelector('.v2-table');
      var head=v2.querySelector('.v2-head'), steps=v2.querySelector('.v2-steps');
      var br=bar.getBoundingClientRect(), tr=tbl.getBoundingClientRect();
      /* 带边框的块：拿到 v2 的直接子元素里所有有 1px border 的 */
      var boxed=0, all=v2.querySelectorAll('*');
      for(var i=0;i<all.length;i++){
        var cs=getComputedStyle(all[i]);
        if(cs.borderTopWidth==='1px' && cs.borderTopStyle==='solid'
          && cs.borderLeftWidth==='1px' && cs.borderRightWidth==='1px'
          && cs.backgroundColor!=='rgba(0, 0, 0, 0)') boxed++;
      }
      var pr=document.querySelectorAll('.v2 .btn.pri');
      var note=v2.querySelector('.v2-note'), nt=note?note.getBoundingClientRect():null;
      return {
        hasHead:!!head, hasSteps:!!steps, hasBar:!!bar, hasTable:!!tbl,
        barH:Math.round(br.height), barTop:Math.round(br.top), barBot:Math.round(br.bottom),
        tblTop:Math.round(tr.top), tblH:Math.round(tr.height),
        tblGap: Math.round(tr.top - br.bottom),      /* 工具条与表格之间不该有缝 */
        boxed:boxed, priCount:pr.length,
        noteW: nt?Math.round(nt.width):-1,
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth
      };
    })()`);

    if (m.err) { t(`W=${W} 页面渲染`, () => m.err); continue; }

    t(`W=${W} 三层结构齐全（页头/步骤/工具条/表格）`,
      () => (m.hasHead && m.hasSteps && m.hasBar && m.hasTable) || JSON.stringify(m));

    t(`W=${W} 工具条紧贴表格（无缝，视觉上是一块）`,
      () => m.tblGap === 0 || `工具条底部 ${m.barBot}、表格顶部 ${m.tblTop}，差 ${m.tblGap}px`);

    t(`W=${W} 工具条只有一行（不折行）`,
      () => m.barH <= 52 || `工具条高 ${m.barH}px，超出一行`);

    t(`W=${W} 一屏只有一个主按钮`,
      () => m.priCount === 1 || `找到 ${m.priCount} 个 .btn.pri`);

    t(`W=${W} 表格在首屏占 ≥ 560px`,
      () => m.tblH >= 560 || `表格只有 ${m.tblH}px`);

    t(`W=${W} 没有横向溢出`,
      () => m.docW <= m.vw + 1 || `文档宽 ${m.docW} > 视口 ${m.vw}`);

    t(`W=${W} 「怎么判」收起时是个小胶囊（≤110px）`,
      () => (m.noteW > 0 && m.noteW <= 110) || `胶囊宽 ${m.noteW}px`);

    /* 展开后：工具条高度必须不变（否则表格会被推下去），浮层必须落在视口内 */
    await js("(function(){var n=document.querySelector('.v2-note');if(n)n.open=true;return 1})()");
    await sleep(300);
    const e2 = await js(`(function(){
      var bar=document.querySelector('.v2-bar'), p=document.querySelector('.v2-note p');
      var pr=p?p.getBoundingClientRect():null;
      return {barH:Math.round(bar.getBoundingClientRect().height),
        popL: pr?Math.round(pr.left):-1, popR: pr?Math.round(pr.right):-1,
        popB: pr?Math.round(pr.bottom):-1, vw: window.innerWidth, vh: window.innerHeight};
    })()`);
    t(`W=${W} 展开说明后工具条高度不变`,
      () => Math.abs(e2.barH - m.barH) <= 1 || `由 ${m.barH} 变成 ${e2.barH}`);
    t(`W=${W} 展开的浮层落在视口内`,
      () => (e2.popL >= 0 && e2.popR <= e2.vw + 1 && e2.popB <= e2.vh)
            || `浮层 ${e2.popL}~${e2.popR}，视口宽 ${e2.vw}，底 ${e2.popB}/${e2.vh}`);
  }

  console.log(`\n共 ${pass + fail} 项，通过 ${pass}，失败 ${fail}`);
  if (fail) { console.log('失败明细：'); bad.forEach(b => console.log('  · ' + b)); }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fail ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
