/* gotoCaseRun 的隐患：从场景视图点「回到这次评测」时，
   任务用的表可能和当前 state.ws 不是同一张，state.active 下标就会错。
   node .qa/check_gotorun.js */
const { JSDOM } = require('jsdom');
const path = require('path');
const fs = require('fs');

const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const html = fs.readFileSync(FILE, 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
const d = w.document;
const main = () => d.getElementById('main');

let fails = 0;
const t = (name, fn) => {
  let r; try { r = fn(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

t('前提：至少有两个任务用的是不同的表', () => {
  const set = new Set(w.RUNS.map(r => r.wsIdx === undefined ? 0 : r.wsIdx));
  return set.size >= 2 || `所有任务都在同一张表上（${[...set]}），这条测不出问题`;
});

t('从任务 A 的场景视图跳到任务 B 的样本，落到的行是 B 表里那一行', () => {
  w.regSweepAI();
  /* 找一个用表 X 的任务、和一个用表 Y 的任务（X≠Y），
     先在用 X 的任务里工作（state.ws=X），再跳到 Y 的任务的某条样本 */
  const byWs = {};
  w.RUNS.forEach((r, i) => {
    const wi = r.wsIdx === undefined ? 0 : r.wsIdx;
    (byWs[wi] = byWs[wi] || []).push(i);
  });
  const wss = Object.keys(byWs);
  if (wss.length < 2) return '前提不成立：只有一个 ws';
  const wsA = +wss[0], wsB = +wss[1];
  const runB = byWs[wsB][0];
  const rowsB = w.WS[wsB].rows || [];
  if (!rowsB.length) return '前提不成立：B 表没有行';
  const target = rowsB[rowsB.length - 1];      /* 取最后一行，下标差得明显 */

  /* 先把当前表切成 A（制造"当前 ws 和目标任务 ws 不同"） */
  w.openRun(byWs[wsA][0]);
  const wsBefore = w.state.ws;

  w.gotoCaseRun(runB, target.id);

  const problems = [];
  if (w.state.run !== runB) problems.push(`落在 run${w.state.run}，应为 run${runB}`);
  if (w.state.ws !== wsB) problems.push(`当前表 ws=${w.state.ws}，应为 ws${wsB}`);
  /* 关键：state.active 必须是 B 表里 target 的下标 */
  const rowsNow = w.WS[w.state.ws].rows || [];
  const wantIdx = rowsNow.findIndex(r => r.id === target.id);
  if (w.state.active !== wantIdx) problems.push(`active=${w.state.active}，${target.id} 在 ws${wsB} 里是第 ${wantIdx} 行`);
  /* 用户看得见的那一层：页面高亮的是不是这条 */
  const hl = d.querySelector('#main tr.on, #main .rowon, #main [data-on="1"]');
  w.state.runOpen = false; w.go('runs');
  return !problems.length || problems.join('；');
});

t('跳过去之后，页面上能看到那条样本的编号', () => {
  /* 光改 state 不算：用户要能在屏幕上看到它 */
  w.regSweepAI();
  const byWs = {};
  w.RUNS.forEach((r, i) => {
    const wi = r.wsIdx === undefined ? 0 : r.wsIdx;
    (byWs[wi] = byWs[wi] || []).push(i);
  });
  const wss = Object.keys(byWs);
  if (wss.length < 2) return '前提不成立：只有一个 ws';
  const wsB = +wss[1];
  const runB = byWs[wsB][0];
  const rowsB = w.WS[wsB].rows || [];
  if (rowsB.length < 2) return '前提不成立：B 表行数不足';
  const target = rowsB[rowsB.length - 1];
  w.gotoCaseRun(runB, target.id);
  const txt = (main().textContent || '').replace(/\s+/g, '');
  const ok = txt.indexOf(target.id) >= 0;
  w.state.runOpen = false; w.go('runs');
  return ok || `页面正文里找不到 ${target.id}（前 200 字：${txt.slice(0, 200)}）`;
});

console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
process.exit(fails ? 1 : 0);
