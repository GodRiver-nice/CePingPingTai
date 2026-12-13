/* 表设计页判定配置块：总开关 / 接口配置 / 分段控件 / 联动 / 任务隔离
   node .qa/check_judgecfg.js [文件路径]

   v49 重写：界面从「四个下拉 + 一个假模型枚举」换成
   「总开关 + 接口配置 4 行 + 三组分段控件」。
   旧断言在找 `select`，重构后必然全红 —— 那些红不代表回归，
   只代表断言没跟着设计改。**断言要跟着设计走，不能去代码里凑。**

   刻意保留「在界面上量」的思路：
   配置对了但界面没跟上，是最容易漏的一类。所以每一项既要读 cfg，
   也要读 DOM 上那一段控件现在高亮的到底是哪个按钮。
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
const PORT = 9400 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-jc-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');
  const reload = async () => { await send('Page.navigate', { url }); await sleep(800); };
  const toSchema = async (ri) => { await js(`state.runOpen=true; openRun(${ri}); go('schema'); 1`); await sleep(350); };

  /* 页面上所有 .jc-row 的行名（去掉「已改」角标），以及每行右侧的分段控件高亮项。
     一个函数取全，避免每个用例各写一套选择器 —— 选择器散落就会有一处
     忘了跟着结构改，读成 null 却看起来"通过了"。 */
  const READ_ROWS = `(function(){
    return [].slice.call(document.querySelectorAll('.jc-row')).map(function(r){
      var n = r.querySelector('.jc-n');
      var segEl = r.querySelector('.jc-seg');
      var onBtn = segEl ? segEl.querySelector('button.on') : null;
      var inp = r.querySelector('input');
      return {
        name: (n ? n.textContent : '?').replace(/已改/g,'').trim(),
        dirty: !!r.querySelector('.jc-dirty'),
        segOn: onBtn ? onBtn.textContent.trim() : null,
        segN: segEl ? segEl.querySelectorAll('button').length : 0,
        inputVal: inp ? inp.value : null,
        inputTag: inp ? inp.tagName : null,
        inputType: inp ? (inp.getAttribute('type')||'text') : null,
        h: r.getBoundingClientRect().height
      };
    });
  })()`;

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await reload();
  await js(`localStorage.clear(); 1`);
  await reload();

  /* ─── 1. 默认值：AI 默认开启，且默认这一套与 v46 行为一致 ─── */
  await toSchema(0);
  const def = await js(`(function(){
    var c = judgeCfg(), i = 0;
    var rows = ` + READ_ROWS + `;
    var by = {};
    rows.forEach(function(r){ by[r.name] = r; });
    return { cfg: c, rows: rows, n: rows.length,
             names: rows.map(function(r){return r.name;}),
             hasSelect: document.querySelectorAll('.jc select').length,
             hasSeg: document.querySelectorAll('.jc-seg').length };
  })()`);
  t('默认 AI 是开启的（不然默认就把 AI 列藏了，用户会以为这功能不存在）',
    () => (def.cfg.enabled === true) || ('enabled=' + def.cfg.enabled));
  t('默认四项与 v46 一致：只用模型 / 只判整体 / 全量校验 / 门槛 0.6',
    () => (def.cfg.channel === 'model' && def.cfg.grain === 'overall'
        && def.cfg.sample === 'all' && def.cfg.confFloor === 0.6)
      || ('实际：' + JSON.stringify({ch:def.cfg.channel, gr:def.cfg.grain, sa:def.cfg.sample, cf:def.cfg.confFloor})));
  t('接口配置四项全在：地址 / 密钥 / 模型名 / 超时',
    () => (['API 地址','密钥','模型名','超时'].every(function(k){ return def.names.indexOf(k) >= 0; }))
      || ('行名：' + JSON.stringify(def.names)));
  t('接口地址默认是个 http(s) 地址（不是空串、不是占位符）',
    () => {
      var r = def.rows.filter(function(x){ return x.name === 'API 地址'; })[0];
      return !!(r && r.inputVal && /^https?:\/\//.test(r.inputVal));
    }, );
  t('密钥在界面上是掩码形态，不回显明文',
    () => {
      var r = def.rows.filter(function(x){ return x.name === '密钥'; })[0];
      return !!(r && r.inputVal && r.inputVal.indexOf('\u2022') >= 0);
    });
  t('模型名是**自由文本**，不是下拉（下拉等于在界面上谎称只有那几个模型）',
    () => (def.hasSelect === 0) || ('页面上仍有 ' + def.hasSelect + ' 个 select'));
  t('「选一个」的地方全部是分段控件（与标注台筛选同一套长相）',
    () => (def.hasSeg >= 5) || ('只有 ' + def.hasSeg + ' 个 .jc-seg'));

  /* 界面上每个分段控件高亮的按钮，必须和 cfg 说的一致 */
  t('界面高亮与配置一致（不是配置对了但界面没跟上）',
    () => {
      var by = {}; def.rows.forEach(function(r){ by[r.name] = r; });
      var want = { '判定通道':'只用模型', '判定粒度':'只判整体', '校验方式':'全量校验', '低置信度必进复核':'≤0.60' };
      for (var k in want) {
        if (!by[k]) return '找不到「' + k + '」这一行';
        if (by[k].segOn !== want[k]) return '「' + k + '」界面高亮 ' + by[k].segOn + '，应为 ' + want[k];
      }
      return true;
    });

  /* ─── 2. 联动：抽样 → 比例行出现；切回 → 消失 ─── */
  const part = await js(`(function(){
    jcSetSample('part');
    var rows = ` + READ_ROWS + `;
    var rr = rows.filter(function(r){ return r.name === '抽样比例'; })[0];
    return { n: rows.length, has: !!rr,
             val: rr ? rr.inputVal : null, type: rr ? rr.inputType : null,
             dirty: rows.filter(function(r){return r.dirty;}).map(function(r){return r.name;}) };
  })()`);
  t('切到「抽样校验」后出现抽样比例行（不是禁用，是出现）',
    () => (part.has && part.n === def.n + 1) || ('有比例行=' + part.has + ' 行数 ' + part.n + '（默认 ' + def.n + '）'));
  t('抽样比例默认 30%，是个可编辑的数字框',
    () => (String(part.val) === '30' && part.type === 'number') || ('val=' + part.val + ' type=' + part.type));
  t('改过的项标出「已改」（否则看不出这行不是默认值）',
    () => (part.dirty.indexOf('校验方式') >= 0) || ('已改标记在：' + JSON.stringify(part.dirty)));

  const back = await js(`(function(){
    jcSetSample('all');
    var rows = ` + READ_ROWS + `;
    return { n: rows.length, has: rows.some(function(r){ return r.name === '抽样比例'; }) };
  })()`);
  t('切回「全量校验」后抽样比例行消失（不是留着变灰）',
    () => (back.n === def.n && !back.has) || ('行数 ' + back.n + '，仍有比例行 ' + back.has));

  /* ─── 3. 联动：只用断言 → 模型相关失能但有说明条 ─── */
  const asrt = await js(`(function(){
    jcSetCh('assert');
    var rows = ` + READ_ROWS + `;
    var gr = rows.filter(function(r){ return r.name === '判定粒度'; })[0];
    var segBtns = [].slice.call(document.querySelectorAll('.jc-seg'));
    /* 判定粒度那一组按钮必须被 disabled */
    var grRow = [].slice.call(document.querySelectorAll('.jc-row')).filter(function(r){
      var n = r.querySelector('.jc-n'); return n && n.textContent.indexOf('判定粒度')>=0;
    })[0];
    var btn = grRow ? grRow.querySelector('.jc-seg button') : null;
    var note = document.querySelector('.jc-closed');
    return { n: rows.length,
             hasModelName: rows.some(function(r){return r.name==='模型名';}),
             grainDisabled: btn ? btn.disabled : null,
             noteText: note ? note.textContent.replace(/\\s+/g,' ').trim() : null };
  })()`);
  t('选「只用断言」时接口那四项仍在（消失会让人以为没这个设置）',
    () => (asrt.hasModelName && asrt.n === def.n) || ('hasModelName=' + asrt.hasModelName + ' 行数 ' + asrt.n));
  t('选「只用断言」时判定粒度失能（看得见、点不动）',
    () => (asrt.grainDisabled === true) || ('disabled=' + asrt.grainDisabled));
  t('选「只用断言」时界面上说清"这四项用不到但值还在"',
    () => !!(asrt.noteText && asrt.noteText.indexOf('断言') >= 0 && asrt.noteText.indexOf('保留') >= 0)
      || ('说明条：' + asrt.noteText));

  /* ─── 4. 总开关：关掉后整块收起，且说清三件事 ─── */
  const off = await js(`(function(){
    jcSetCh('model');
    jcSet('enabled', false);
    var rows = ` + READ_ROWS + `;
    var closed = document.querySelector('.jc-closed');
    return { n: rows.length,
             names: rows.map(function(r){return r.name;}),
             onlyTop: rows.length === 1 && rows[0].name === 'AI 参与判定',
             topSeg: rows[0] ? rows[0].segOn : null,
             closedText: closed ? closed.textContent.replace(/\\s+/g,' ').trim() : null,
             hasEndpoint: !!(document.body.innerHTML.indexOf('API 地址') >= 0 && document.querySelector('.jc-txt')) };
  })()`);
  t('关掉 AI 后只剩总开关一行，其余配置整块收起（不留半套灰控件）',
    () => (off.onlyTop) || ('还剩 ' + off.n + ' 行：' + JSON.stringify(off.names)));
  t('关掉后总开关自己高亮在「关闭」上（不是关了但看着还开着）',
    () => (off.topSeg === '关闭') || ('高亮在 ' + off.topSeg));
  t('关掉后界面上写清"AI 列不出现 / 不收 AI 判差 / 配置没被清掉"三件事',
    () => {
      var s = off.closedText || '';
      var a = s.indexOf('AI 判定') >= 0 || s.indexOf('AI 列') >= 0;
      var b = s.indexOf('回归集') >= 0;
      var c = s.indexOf('没有被清掉') >= 0 || s.indexOf('没被清掉') >= 0;
      return !!(a && b && c) || ('缺：' + [a?'':'AI列', b?'':'回归集', c?'':'没清掉'].filter(Boolean).join('/'));
    });

  /* 关掉再开回来，原来的值必须还在 —— 界面上承诺了"没被清掉"，得真成立 */
  const reopen = await js(`(function(){
    var before = judgeCfg();
    jcSet('enabled', true);
    var after = judgeCfg();
    return { before: before, after: after,
             rows: document.querySelectorAll('.jc-row').length };
  })()`);
  t('重新开启后配置原样回来（"没被清掉"不是一句空话）',
    () => (reopen.after.endpoint === reopen.before.endpoint
        && reopen.after.apiModel === reopen.before.apiModel
        && reopen.after.channel === reopen.before.channel
        && reopen.after.confFloor === reopen.before.confFloor)
      || ('before=' + JSON.stringify(reopen.before) + ' after=' + JSON.stringify(reopen.after)));

  /* ─── 5. 任务隔离（双向）─── */
  const iso = await js(`(function(){
    var pair = null;
    for (var a = 0; a < RUNS.length && !pair; a++)
      for (var b = a + 1; b < RUNS.length; b++)
        if ((RUNS[a].wsIdx||0) === (RUNS[b].wsIdx||0)) { pair = [a, b]; break; }
    if (!pair) return {err:'没有共用数据集的任务对，隔离性测不出来'};
    var A = pair[0], B = pair[1];
    /* **前提必须自证**：A 必须是 !==0 的下标，否则"键写死 0"这种破坏
       与正确实现完全等价，断言永远绿（r23 就是这么栽的）。 */
    state.runOpen = true; openRun(A); go('schema');
    jcSetCh('assert');
    jcSet('confFloor', 0.8);
    var cfgA = judgeCfg();

    openRun(B); go('schema');
    var cfgB = judgeCfg();
    var rows = ` + READ_ROWS + `;
    var by = {}; rows.forEach(function(r){ by[r.name] = r; });
    return { A: A, B: B, cfgA: cfgA, cfgB: cfgB, Aneq0: (A !== undefined && A !== null),
             uiChannelB: by['判定通道'] ? by['判定通道'].segOn : null,
             uiConfB: by['低置信度必进复核'] ? by['低置信度必进复核'].segOn : null };
  })()`);
  t('【前提】存在共用同一份数据的任务对', () => (!iso.err) || iso.err);
  t('任务级隔离：A 改通道/门槛后，B 的配置仍是默认值',
    () => (iso.cfgA.channel === 'assert' && iso.cfgA.confFloor === 0.8
        && iso.cfgB.channel === 'model' && iso.cfgB.confFloor === 0.6)
      || ('A=' + JSON.stringify({ch:iso.cfgA.channel,cf:iso.cfgA.confFloor})
        + '  B=' + JSON.stringify({ch:iso.cfgB.channel,cf:iso.cfgB.confFloor})));
  t('任务级隔离：界面上 B 的通道/门槛高亮回默认（不是数据对了界面没跟上）',
    () => (iso.uiChannelB === '只用模型' && iso.uiConfB === '≤0.60')
      || ('B 界面通道=' + iso.uiChannelB + ' 门槛=' + iso.uiConfB));

  const iso2 = await js(`(function(){
    openRun(${iso.B}); go('schema');
    jcSetCh('both');
    var cfgB = judgeCfg();
    openRun(${iso.A}); go('schema');
    var cfgA = judgeCfg();
    return { cfgA: cfgA, cfgB: cfgB };
  })()`);
  t('任务级隔离（反方向）：改 B 后 A 不被改写（键写死就会漏成这样）',
    () => (iso2.cfgB.channel === 'both' && iso2.cfgA.channel === 'assert')
      || ('run' + iso.B + '=' + iso2.cfgB.channel + '  run' + iso.A + '=' + iso2.cfgA.channel
        + '。若 A 变成 B 的值，说明写入没按任务分键'));

  /* ─── 6. 共用提示 ─── */
  const share = await js(`(function(){
    openRun(${iso.A}); go('schema');
    var off2 = document.querySelector('.jc-off');
    return { text: off2 ? off2.textContent.replace(/\\s+/g,' ').trim() : null };
  })()`);
  t('共用同一份数据的任务数 >1 时，界面上说明「配置只作用于当前任务」',
    () => !!(share.text && share.text.indexOf('共用') >= 0
        && (share.text.indexOf('互不影响') >= 0 || share.text.indexOf('各配各的') >= 0))
      || ('没找到这句说明：' + share.text));

  /* ─── 7. 测试连接：必须能把失败也演出来 ───
     只有成功分支的演示，会让人以为这个按钮永远绿，
     真接后端时才发现界面上没有"连不通"这个状态。 */
  const test1 = await js(`(function(){
    var log = [];
    var keep = window.toast;
    window.toast = function(m){ log.push(m); };
    jcSet('enabled', true);
    jcTest();
    var okMsg = log.slice(-1)[0] || '';
    setJudgeCfg('endpoint', 'ftp://x'); jcTest();
    var badMsg = log.slice(-1)[0] || '';
    setJudgeCfg('endpoint', 'https://ai-gateway.internal.corp/v1/judge');
    setJudgeCfg('apiModel', ''); jcTest();
    var noModel = log.slice(-1)[0] || '';
    setJudgeCfg('apiModel', 'judge-llm-v2');
    setJudgeCfg('apiKey', ''); jcTest();
    var noKey = log.slice(-1)[0] || '';
    setJudgeCfg('apiKey', 'sk-corp-\u2022\u2022\u2022\u20223f2a');
    window.toast = keep;
    return { ok: okMsg, bad: badMsg, noModel: noModel, noKey: noKey };
  })()`);
  t('测试连接：正常配置时报成功，并带上延迟和模型名',
    () => !!(test1.ok.indexOf('成功') >= 0 && /\d+ms/.test(test1.ok) && test1.ok.indexOf('judge-llm-v2') >= 0)
      || ('实际：' + test1.ok));
  t('测试连接：地址格式不对时报失败（不是永远成功）',
    () => !!(test1.bad.indexOf('失败') >= 0 && test1.bad.indexOf('http') >= 0) || ('实际：' + test1.bad));
  t('测试连接：模型名为空 / 密钥为空各有自己的失败原因',
    () => !!(test1.noModel.indexOf('失败') >= 0 && test1.noKey.indexOf('失败') >= 0
        && test1.noModel !== test1.noKey)
      || ('模型空：' + test1.noModel + ' ／ 密钥空：' + test1.noKey));

  /* ─── 8. 输入框校验：地址非法要拦下并还原，不能静默存进配置 ─── */
  const blur = await js(`(function(){
    var log = []; var keep = window.toast;
    window.toast = function(m){ log.push(m); };
    var box = document.createElement('input');
    box.value = 'not-a-url';
    jcBlur('endpoint', box);
    var after = judgeCfg().endpoint;
    var msgs = log.slice();
    window.toast = keep;
    return { endpoint: after, boxVal: box.value, msgs: msgs };
  })()`);
  t('API 地址填非法值时被拦下、配置不变、输入框还原（不静默存进去）',
    () => !!(blur.endpoint && /^https?:\/\//.test(blur.endpoint)
        && blur.boxVal === blur.endpoint
        && blur.msgs.some(function(m){ return m.indexOf('http') >= 0; }))
      || ('配置=' + blur.endpoint + ' 框=' + blur.boxVal + ' 提示=' + JSON.stringify(blur.msgs)));

  console.log('\n=== ' + (fails ? ('失败 ' + fails + ' 项') : '全部通过') + ' ===');
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
