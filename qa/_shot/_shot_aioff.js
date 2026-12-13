/* 截 AI 开 / 关两态：表设计配置块、标注台、报告页
   node .qa/_shot_aioff.js
   每张图按**元素**定位（不手写坐标），因为配置块高度会随开关变化。
   截图前轮询到连续两次几何读数相同 —— 固定 sleep 在 headless 下不可靠（帧被节流）。 */
const path = require('path'), { spawn } = require('child_process');
const http = require('http'), ws = require('ws'), fs = require('fs');
function __resolveExe(){
  const fs2=require('fs'), path2=require('path'), os2=require('os');
  if(process.env.CHROME_EXE && fs2.existsSync(process.env.CHROME_EXE)) return process.env.CHROME_EXE;
  const cands=[];
  const caches=[path2.join(os2.homedir(),'Library/Caches/ms-playwright'),
                path2.join(os2.homedir(),'.cache/ms-playwright'),
                path2.join(os2.homedir(),'AppData/Local/ms-playwright')];
  for(const c of caches){
    if(!fs2.existsSync(c)) continue;
    for(const d of fs2.readdirSync(c)){
      if(!d.startsWith('chromium_headless_shell')) continue;
      cands.push(path2.join(c,d,'chrome-mac','headless_shell'),
                 path2.join(c,d,'chrome-win','chrome-headless-shell.exe'),
                 path2.join(c,d,'chrome-linux','headless_shell'));
    }
  }
  cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
             '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
             'C:/Program Files/Google/Chrome/Application/chrome.exe');
  for(const p of cands){ try{ if(fs2.existsSync(p)) return p; }catch(e){} }
  throw new Error('找不到可用浏览器，请设置 CHROME_EXE 环境变量');
}
const EXE = __resolveExe();
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9860 + Math.floor(Math.random() * 50);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-sa-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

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
  const DPR = 2;
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: DPR, mobile: false });
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');
  await send('Page.navigate', { url }); await sleep(900);
  await js(`localStorage.clear(); 1`);
  await send('Page.navigate', { url }); await sleep(900);

  /* 页面**绝对坐标**：rect + 沿祖先累加的滚动量，**排除 html/body**
     （documentElement.scrollTop 与 window.scrollY 是同一个值，加两次偏移翻倍 → 全白图） */
  const absBox = sel => js(`(function(){
    var el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    var r = el.getBoundingClientRect();
    var sx = window.scrollX, sy = window.scrollY;
    /* 沿祖先累加，但**排除 html / body** —— 那两个的 scrollTop 和 window.scrollY
       是同一个值，加两次偏移直接翻倍，截出来就是一片空白。 */
    var p = el.parentElement;
    while (p && p !== document.documentElement && p !== document.body){
      sx += p.scrollLeft || 0; sy += p.scrollTop || 0;
      p = p.parentElement;
    }
    return { x: r.left + sx, y: r.top + sy, w: r.width, h: r.height,
             vh: window.innerHeight, vTop: r.top };
  })()`);

  /* 轮询到连续两次读数相同（过渡结束）；固定毫秒在 headless 下不可靠 */
  const settle = async (sel, tries = 30) => {
    let prev = null;
    for (let i = 0; i < tries; i++) {
      const b = await absBox(sel);
      if (b && prev && Math.abs(b.h - prev.h) < 0.5 && Math.abs(b.y - prev.y) < 0.5) return b;
      prev = b; await sleep(90);
    }
    return prev;
  };

  async function shot(sel, out, pad) {
    /* **先把它滚进视口。** 实测：表设计配置块在 y=1397，视口只有 1000 高，
       整块在视口下方 —— 而 headless 不渲染视口外的区域，clip 指过去就是一张白图。
       上一版就是这么截出全白的（还"稳定地"白，因为位置一直没变）。 */
    await js(`(function(){
      var el = document.querySelector(${JSON.stringify(sel)});
      if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' });
    })()`);
    await sleep(220);
    const b = await settle(sel);
    if (!b) { console.log('  找不到 ' + sel); return; }
    const p = pad === undefined ? 8 : pad;
    /* 视口装不下整块时，只能截到视口这一屏 —— 记下来，别让"截了一部分"
       看起来像"整块就是这样"。 */
    if (b.vTop + b.h > (await js('window.innerHeight')) + 1)
      console.log('  ⚠ 这块比视口高，只截到第一屏（' + Math.round(b.h) + ' 中的可见部分）');
    const clip = { x: Math.max(0, b.x - p), y: Math.max(0, b.y - p), width: b.w + p * 2, height: b.h + p * 2, scale: 1 };
    const s = await send('Page.captureScreenshot', { format: 'png', clip: clip });
    fs.writeFileSync(path.resolve(__dirname, out), Buffer.from(s.data, 'base64'));
    console.log('  saved ' + out + '  ' + Math.round(clip.width) + '×' + Math.round(clip.height) + ' (css)');
  }

  const RI = await js(`(function(){
    for (var i = 0; i < RUNS.length; i++){
      var w = WS[RUNS[i].wsIdx === undefined ? 0 : RUNS[i].wsIdx];
      if (w && (w.rows||[]).some(function(r){ return !!r.ai; })) return i;
    }
    return 0;
  })()`);

  /* ---------- 1. 表设计：配置块（AI 开） ---------- */
  await js(`state.runOpen=true; openRun(${RI}); state.run=${RI}; setJudgeCfg('enabled', true); go('schema'); 1`);
  await sleep(420);
  console.log('[1] 表设计 · AI 开');
  await shot('.card:has(.jc-top)', '_shot_cfg_on.png', 6);

  /* ---------- 2. 表设计：配置块（AI 关） ---------- */
  await js(`setJudgeCfg('enabled', false); render(); 1`);
  await sleep(360);
  console.log('[2] 表设计 · AI 关');
  await shot('.card:has(.jc-closed)', '_shot_cfg_off.png', 6);

  /* ---------- 3. 标注台（AI 开） ---------- */
  await js(`setJudgeCfg('enabled', true); go('annotate'); state.filter='all'; state.q=''; render(); 1`);
  await sleep(420);
  console.log('[3] 标注台 · AI 开');
  await shot('.atwrap', '_shot_ann_on.png', 4);

  /* ---------- 4. 标注台（AI 关） ---------- */
  await js(`setJudgeCfg('enabled', false); render(); 1`);
  await sleep(420);
  console.log('[4] 标注台 · AI 关');
  await shot('.atwrap', '_shot_ann_off.png', 4);

  /* ---------- 5. 报告页：一致性与 AI 判定质量（AI 关） ----------
     按**标题文字**定位这两张卡，不按下标。页面上卡片顺序会变（这一版
     任务结论卡就排在最前），按下标取必然拿错 —— 上一版截到的是"任务结论"，
     而我要看的是"一致性"和"AI 判定质量"。 */
  await js(`go('report'); 1`);
  await sleep(520);
  console.log('[5] 报告页 · AI 关');
  const mark = await js(`(function(){
    var cs = [].slice.call(document.querySelectorAll('.card.sec'));
    ['一致性','AI 判定质量'].forEach(function(want, i){
      var c = cs.filter(function(x){
        var h = x.querySelector('.sec-h');
        return h && h.textContent.indexOf(want) >= 0;
      })[0];
      if (c) c.setAttribute('data-shot', 'k' + i);
    });
    return document.querySelectorAll('[data-shot]').length;
  })()`);
  console.log('  定位到 ' + mark + ' 张卡');
  await shot('[data-shot="k0"]', '_shot_rep_cons_off.png', 6);
  await shot('[data-shot="k1"]', '_shot_rep_aiq_off.png', 6);

  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
