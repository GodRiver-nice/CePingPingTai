/* 反向验证 r15：新加的 5 条页面断言能不能失败。
   全绿本身不算证据——必须破坏实现，看它报不报。

   [E] 回归集页从导航里撤掉        → 「在全局导航里」必须红
   [F] 回归集页塞进 flow 组（进任务也出现）→ 「进任务后不出现」必须红
   [G] 视图按钮只留一个            → 「两个视图」必须红
   [H] 场景视图把并集换成条数相加   → 「按场景用并集」必须红
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const file = path.resolve(__dirname, '..', '评测平台Demo.html');
const ORIG = fs.readFileSync(file, 'utf8');

const CASES = [
  {
    id: '[E]',
    name: '回归集入口从全局导航里撤掉',
    from: "    ['regsets','回归集','bc','admin',0]",
    to:   "    /* 破坏：入口撤掉 */",
    shouldFail: ['回归集页在全局导航里']
  },
  {
    id: '[F]',
    /* 第一版这里只加了第 7 位 scope=1（`['regsets',...,0,0,1]`），**破坏没生效**：
       该项仍在 `{g:'', items:[...]}` 这个非 flow 组里，而 renderNav 有组级过滤
       `if (!grp.flow && state.runOpen && !worker) return;`——进任务后整组不渲染，
       改单个项的字段根本影响不到结果。那不是断言假绿，是破坏无效。
       变成「真的把它挪进 flow 组」才测得到：从全局组删掉 + 塞进 flow 组 items。 */
    name: '回归集入口被挪进 flow 组（进任务也出现、全局反而不见）',
    subs: [
      { from: "    ['regsets','回归集','bc','admin',0]\r\n  ]},",
        to:   "  ]}," },
      { from: "    ['badcase','问题清单','bc','admin',0,'report',1]\r\n",
        to:   "    ['badcase','问题清单','bc','admin',0,'report',1],\r\n    ['regsets','回归集','bc','admin',0,0,1]\r\n" }
    ],
    shouldFail: ['回归集页在全局导航里']
  },
  {
    id: '[G]',
    name: '回归集页少一个视图',
    from: "     '<button class=\"' + (view === 'scene' ? 'on' : '') + '\" onclick=\"setRegView(\\'scene\\')\">按场景</button>'",
    to:   "     ''",
    shouldFail: ['按任务/按场景两个视图']
  },
  {
    id: '[H]',
    name: '场景视图不做并集，直接把各任务条数堆起来',
    from: "    var items = sceneReg(s);",
    to:   "    var items = []; ri.forEach(function(x){ bcaseOfRun(x).forEach(function(b){ items.push(b); }); });",
    shouldFail: ['按场景」用的是包并集', '场景回归集是并集']
  },
  {
    id: '[I]',
    /* 恢复 v44 的兜底写法：反查不到就当成第 1 格。
       这是把「新增的三条断言」直接对着它要防的那个错误验一遍。 */
    name: '全局页的进度条兜底回第 1 格（v44 的老写法）',
    from: "  if (at < 0) return '';",
    to:   "  if (at < 0) at = (typeof ci === 'number' ? ci : 0);",
    shouldFail: ['不在四步流程里的页面不画进度条', '全局页的「下一步」不会指向']
  },
  {
    id: '[J]',
    /* 把整条 rail 撤掉——上一类"不该出现"型断言最怕的假绿：
       如果只写「全局页没有进度条」，rail() 直接 return '' 也全过。
       这条如果抓不到「四步内的页面仍然有进度条」，说明那条断言没用。 */
    name: '整条进度条撤掉（正确页面也没有了）',
    from: "  if (at < 0) return '';",
    to:   "  return '';",
    shouldFail: ['四步内的页面仍然有进度条']
  },
  {
    id: '[K]',
    /* 把「进这个任务」改回靠 ws 反查（记忆里真犯过的错：图像那张表被 3 个任务共用，
       按 ws 反查只会进第一个）。破坏成 openRun(0) 会出现"6 张卡全进同一个任务"。 */
    name: '「进这个任务」不再带 run 号，全进第一个任务',
    from: "onclick=\"openRun(' + x.run + ');go(\\'badcase\\')\"",
    to:   "onclick=\"openRun(0);go(\\'badcase\\')\"",
    shouldFail: ['进这个任务」进的是那一个任务']
  },
  {
    id: '[L]',
    /* 跳回退成旧行为：落问题清单而不是标注台。
       问题清单只列判过差的样本，从场景汇总点一条没判过差的就看不到——
       这正是本轮要修的缺陷，用它反验新断言。 */
    name: '跳回退成落问题清单（旧行为）',
    from: "function gotoCaseRun(runIdx, rowId){\r\n  openRun(runIdx, 'annotate');",
    to:   "function gotoCaseRun(runIdx, rowId){\r\n  openRun(runIdx, 'badcase');",
    shouldFail: ['场景汇总跳回原任务，落在标注台']
  },
  {
    id: '[M]',
    /* 去掉定位：只落到标注台、不管哪一行。用户到了正确的地方却看不到目标样本。 */
    name: '跳回时不再定位到目标行',
    from: "  if (at >= 0) state.active = at;",
    to:   "  /* 破坏：不定位 */",
    shouldFail: ['场景汇总跳回原任务，落在标注台']
  },
  {
    id: '[N]',
    /* 破坏「openRun 之后又把筛选改回去」——这才是真正会让人看不到目标行的错。
       上一版破坏的是 gotoCaseRun 里那句冗余清 filter，那是无效破坏：
       openRun 自己就会清，删掉它行为不变（本轮实测 0 项红）。
       那种"看着更保险"的重复代码还有个坏处：它让这个缺陷测不出来。
       现在改成把 openRun 的清筛选**换成设成 todo + 搜索词**，
       模拟"跳过去之后筛选还在挡着"。 */
    name: '跳回时筛选仍停在"待判"，目标行被挡住',
    from: "  state.active = 0; state.filter = 'all'; state.q = ''; state.drawer = null;",
    to:   "  state.active = 0; state.filter = 'todo'; state.q = 'zzz没这个词'; state.drawer = null;",
    shouldFail: ['跳转落点不依赖筛选']
  },
  {
    id: '[O]',
    /* 把高亮改回"刷整行底色 + !important"——那会把图片、单选、按钮一起染黄。 */
    name: '跳转高亮改回刷整行底色',
    from: ".at tbody tr.row-flash td{box-shadow:inset 0 2px 0 #E8A33D, inset 0 -2px 0 #E8A33D}",
    to:   ".at tbody tr.row-flash td{background:#FFF6E0 !important}",
    shouldFail: ['跳转高亮不刷单元格底色']
  }
];

let restored = false;
function restore() {
  if (restored) return;
  restored = true;
  try { fs.writeFileSync(file, ORIG, 'utf8'); } catch (e) {}
}
process.on('exit', restore);
process.on('SIGINT', () => { restore(); process.exit(130); });
process.on('SIGTERM', () => { restore(); process.exit(143); });

function runSelf() {
  let out = '';
  try {
    out = execFileSync('node', [path.join(__dirname, 'selfcheck.js')],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 240000 });
  } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
  const fails = [];
  out.split(/\r?\n/).forEach(l => {
    const m = l.match(/^✗ (.+?)(?:\s+→|$)/);
    if (m) fails.push(m[1].trim());
  });
  const ok = (out.match(/通过 (\d+)，失败 (\d+)/) || []);
  return { fails, pass: +ok[1] || 0, fail: +ok[2] || 0 };
}

const report = [];
/* 支持只跑某几个：node .qa/r15_pagenav.js K   （一个 selfcheck 约 40s，
   全跑 7 个会超过 15 分钟上限被 SIGTERM 杀掉，而 SIGTERM 虽然接了还原，
   杀在写文件那一刻仍可能把源码留在破坏状态——本轮真发生过一次）。 */
const ONLY = process.argv.slice(2).filter(a => a.startsWith('[') || /^[A-Z]$/.test(a))
  .map(a => a.startsWith('[') ? a : '[' + a + ']');
const picked = ONLY.length ? CASES.filter(c => ONLY.includes(c.id)) : CASES;
if (ONLY.length && !picked.length) {
  console.log('没有匹配的用例，可选：' + CASES.map(c => c.id).join(' '));
  process.exit(1);
}
try {
  for (const c of picked) {
    /* 破坏串可能有多段（比如「从一个组删掉、塞进另一个组」要动两处）。
       每一段都必须是**唯一命中**，否则改的不是我想改的那一处，破坏同样无效。 */
    const subs = c.subs || [{ from: c.from, to: c.to }];
    let bad = '';
    for (const s of subs) {
      const n = ORIG.split(s.from).length - 1;
      if (n !== 1) { bad = `破坏串命中 ${n} 次（应为 1）：${JSON.stringify(s.from).slice(0, 60)}`; break; }
    }
    if (bad) { report.push({ ...c, error: bad }); continue; }
    let broken = ORIG;
    subs.forEach(s => { broken = broken.replace(s.from, s.to); });
    fs.writeFileSync(file, broken, 'utf8');
    const r = runSelf();
    fs.writeFileSync(file, ORIG, 'utf8');
    const hit = c.shouldFail.some(k => r.fails.some(f => f.includes(k)));
    report.push({ id: c.id, name: c.name, fail: r.fail, fails: r.fails, hit, shouldFail: c.shouldFail });
  }
} finally { restore(); }

console.log('\n=== 反向验证 r15（新页面断言） ===\n');
let allGood = true;
report.forEach(r => {
  if (r.error) { allGood = false; console.log(`${r.id} ${r.name}\n   ✗ 脚本问题：${r.error}\n`); return; }
  if (!r.hit) allGood = false;
  console.log(`${r.id} ${r.name}\n   失败 ${r.fail} 项 → ${r.hit ? '✓ 报了' : '✗ 假绿'}`);
  if (!r.hit) console.log(`   期望报警：${r.shouldFail.join('/')}\n   实际失败：${r.fails.join(' / ') || '(无)'}`);
  console.log('');
});
console.log(allGood ? '新断言全部能失败' : '有假绿，断言需要改');
console.log('\n=== 源码已还原 ===');
