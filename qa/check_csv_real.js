/* 真 CSV 导出的端到端验证：点按钮 → 拿到 Blob → 当文本读回来 → 解析。
   node .qa/check_csv_real.js

   为什么不用单测断言"实现里有 \uFEFF"：那是查字符串，不是查"用户能不能打开"。
   真问题只有三种，全在字节层：
   ① Excel 打开中文乱码 → 必须有 UTF-8 BOM，且**在最前面**
   ② 换行不认 → 必须是 CRLF
   ③ 字段里有逗号/引号/换行时列错位 → 必须双引号包裹 + 内部引号翻倍

   这里把导出的 Blob 真的读出来，用**自己写的 CSV 解析器**反解，
   再跟界面上显示的行数/内容对账——不信任导出代码自己的说法。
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
const PORT = 9560 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-csv-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

let fails = 0;
const t = (name, fn) => {
  let r; try { r = fn(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

/* 极简 CSV 解析：支持双引号包裹、内部 "" 转义、字段内换行。
   故意不复用任何外部库——这是"用户那边的读取器"的最简替身。 */
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else q = false;
      } else cell += c;
    } else {
      if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\r') { /* 跳过，下一轮处理 \n */ }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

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

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(800);

  /* 造数据：其中一条的提示词里带逗号、双引号、换行——
     这三个字符是 CSV 最经典的三处列错位来源，必须出现在用例里。 */
  const nano = await js(`(function(){
    setRole('admin');
    var ws0 = WS[0];
    var tpl = (ws0.rows[0] && ws0.rows[0].dims) || [];
    var dimTpl = tpl.map(function(d){ return {n:d.n,s:d.s,w:d.w,o:d.o,b:d.b}; });
    Object.keys(REG).forEach(function(k){ if(String(k).split('|')[0]==='0') delete REG[k]; });
    var nasty = '含逗号,和"引号"以及\\n换行的提示词';
    var rows = [];
    for (var i=0;i<6;i++){
      rows.push({
        id: 'C-' + (i+1),
        prompt: i===2 ? nasty : ('普通样本 ' + (i+1)),
        scene: 'portrait',
        ai: {v:'bad', conf:0.8}, note: '',
        dims: dimTpl.map(function(d,k){ return {n:d.n,s:d.s,w:d.w,o:d.o,b:d.b,
          g: (i>=1 && k%2===0) ? 'bad':'good'}; })
      });
    }
    ws0.rows = rows; RUNS[0].wsIdx = 0;
    state.runOpen = true; state.run = 0; state.ws = 0;
    regSweepAI();
    state.page='regsets'; state.regScope='task:0'; state.regListQ='';state.regListDim='';
    go('reglist');
    return {n: rows.length, nasty: nasty};
  })()`);
  await sleep(300);

  /* 拦 Blob：把导出的文本抓出来，同时阻止真的下载（headless 下载目录不可控）。

     **必须用 readAsArrayBuffer 看原始字节，不能用 readAsText**：
     `readAsText` 会按 UTF-8 解码并**吃掉 BOM**（BOM 不是字符，是编码标记），
     于是 charCodeAt(0) 拿到的是"行"字的 U+884C —— 导出实现明明写了 \uFEFF，
     断言却报"没有 BOM"。这是**测试方法的问题，不是实现的缺陷**。
     同理"CRLF 个数"也不能在解码后的字符串上数：解码器可能把 \r\n 转成 \n。
     要验编码层的东西，就得在字节层验。 */
  const bytes = await js(`(function(){
    return new Promise(function(resolve){
      var origCreate = URL.createObjectURL;
      URL.createObjectURL = function(blob){
        var fr = new FileReader();
        fr.onload = function(){
          URL.createObjectURL = origCreate;
          resolve(Array.prototype.slice.call(new Uint8Array(fr.result)));
        };
        fr.readAsArrayBuffer(blob);
        return 'blob:stub';
      };
      var origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function(){ /* noop */ };
      try { exportRegCSV(); } catch(e){ URL.createObjectURL = origCreate; resolve('_THROW_' + e.message); }
      setTimeout(function(){ HTMLAnchorElement.prototype.click = origClick; }, 3000);
    });
  })()`);

  if (typeof bytes === 'string') {
    console.log('导出抛错：' + bytes); process.exit(1);
  }
  const buf = Buffer.from(bytes);
  const csv = buf.toString('utf8');        /* 只用来做内容对账，编码判断看字节 */
  console.log(`导出的字节数 ${buf.length}`);

  t('导出拿到了内容', () => buf.length > 0 || '取到 0 字节');
  t('最前面是 UTF-8 BOM（Excel 打开中文不乱码）', () => {
    /* 字节层：EF BB BF。这是 Excel 认 UTF-8 的唯一依据，
       缺了它中文会变成乱码，而用户只会说"你们导出的文件是坏的"。 */
    const ok = buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
    return ok || `头三个字节是 ${[...buf.slice(0, 3)].map(b => '0x' + b.toString(16)).join(' ')}`;
  });
  t('BOM 只出现一次、且在最前面', () => {
    /* 出现在中间会变成正文里的乱码字符（用户看到单元格开头多一个怪符号） */
    let n = 0;
    for (let i = 0; i + 2 < buf.length; i++) {
      if (buf[i] === 0xEF && buf[i + 1] === 0xBB && buf[i + 2] === 0xBF) n++;
    }
    return n === 1 || `BOM 出现了 ${n} 次`;
  });
  t('换行是 CRLF（Excel / Windows 通用）', () => {
    /* 字节层数：0A 前面必是 0D。裸 LF 在 Excel 里可能被当成一行。
       **但引号里的换行是合法的**：字段内容本身含换行（提示词里就有），
       那种 LF 被双引号包着，是这一个单元格的内容，不是行尾。
       所以只查"引号外"的裸 LF —— 不区分这一点会误报
       （第一版就报了"1 处裸 LF 第 395 字节"，那正是造进去的那条提示词）。 */
    let inQ = false;
    const bareLF = [];
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b === 0x22) {                      /* 双引号：字段边界（内部 "" 由解析器处理） */
        if (inQ && buf[i + 1] === 0x22) { i++; continue; }
        inQ = !inQ;
      }
      if (b === 0x0A && buf[i - 1] !== 0x0D && !inQ) bareLF.push(i);
    }
    if (bareLF.length) return `${bareLF.length} 处引号外的裸 LF（第 ${bareLF.slice(0, 3).join(',')} 字节）`;
    const crlf = (csv.match(/\r\n/g) || []).length;
    return crlf >= 7 || `CRLF 只有 ${crlf} 处（6 条数据 + 表头 应 ≥ 7）`;
  });

  const rows = parseCSV(csv.replace(/^\uFEFF/, ''));
  t('表头是 6 列且顺序不变', () => {
    const h = rows[0] || [];
    const want = ['行号', '差在哪', '提示词 / 任务描述', '来源', '涉及任务', '首次收录'];
    return (h.length === want.length && want.every((x, i) => h[i] === x))
      || `表头是 ${JSON.stringify(h)}`;
  });
  t('导出的条数 = 界面上筛出来的条数', () => (rows.length - 1) === nano.n
    || `CSV 有 ${rows.length - 1} 条数据行，页面说 ${nano.n} 条`);
  t('每一行都是 6 列（含逗号/引号/换行的那条也没错位）', () => {
    const bad = rows.slice(1).map((r, i) => r.length !== 6 ? `第${i + 1}行${r.length}列` : null).filter(Boolean);
    return !bad.length || bad.slice(0, 3).join('、');
  });
  t('含特殊字符的提示词被完整还原（没丢字、没被截断）', () => {
    const hit = rows.slice(1).filter(r => (r[2] || '').indexOf('含逗号') >= 0)[0];
    if (!hit) return '导出里找不到那条带特殊字符的样本';
    return hit[2] === nano.nasty || `读回来是「${hit[2]}」，应为「${nano.nasty}」`;
  });
  t('行号一列没有引号残留', () => {
    const bad = rows.slice(1).filter(r => /["\uFEFF]/.test(r[0] || ''));
    return !bad.length || `${bad.length} 行行号带引号/BOM 残留：${bad.slice(0, 3).map(r => JSON.stringify(r[0])).join(',')}`;
  });
  t('「涉及任务」列写的是任务名，不是任务 id', () => {
    const v = rows[1] && rows[1][4];
    if (!v) return '第 1 条数据的「涉及任务」是空的';
    return /[^\d\s]/.test(v) || `看起来是数字 id：${v}`;
  });

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
