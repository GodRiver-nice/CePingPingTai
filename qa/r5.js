/* 反向验证：v42 新增的两条版本号断言，和 check_nav 新增的两条作用域断言。
   为什么单独写：这几条都是「加了以后必须会红」的断言。
   如果它们怎么破坏都不报警，说明断言写成了恒真式（比如正则没匹配上，
   两个 undefined 相等就通过）—— 这正是最容易骗过自己的写法。

   规矩（前几轮踩出来的）：
     ① 每次只破坏一条，别一次破坏一堆（分不清是谁抓到的）
     ② finally 里无条件还原，MISS 分支也必须还原
     ③ 每条结果立刻 flush 落盘，中途被打断不至于全丢
     ④ 验证脚本不能和被测文件并发跑（会读到中间态）
*/
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const F = path.resolve(__dirname, '..', '评测平台Demo.html');
const base = fs.readFileSync(F, 'utf8');
const LOG = path.resolve(__dirname, 'r5.txt');
fs.writeFileSync(LOG, '');

const log = s => { fs.appendFileSync(LOG, s + '\n'); };

/* 破坏 → 跑某脚本 → 看有没有出现预期的报警关键字 */
function breakAndRun(title, mutate, script, mustShow) {
  let out = '';
  try {
    fs.writeFileSync(F, mutate(base));
    const r = cp.spawnSync('node', [path.join('.qa', script)], {
      encoding: 'utf8', cwd: path.resolve(__dirname, '..'), timeout: 180000
    });
    out = (r.stdout || '') + (r.stderr || '');
  } catch (e) {
    out = 'EXCEPTION: ' + e.message;
  } finally {
    /* 无条件还原。曾经 MISS 分支忘了还原，一条残留让后面每条都报警，
       看起来「全都抓到了」，其实是同一个错在反复报。 */
    fs.writeFileSync(F, base);
  }

  const hit = mustShow.every(k => out.includes(k));
  log(`${hit ? '✓' : '✗ 假绿'}  ${title}  → ${hit ? '报警' : '没报警'}`);
  if (!hit) {
    log('      想看到: ' + JSON.stringify(mustShow));
    /* 只打尾部，避免整屏 output 糊住日志 */
    log('      实际尾部: ' + out.split('\n').filter(Boolean).slice(-4).join(' | '));
  }
  return hit;
}

const results = [];

/* ---- 1. 两处版本号写成不一样 ---- */
results.push(breakAndRun(
  '只改标题、不改侧栏（版本号不一致）',
  s => s.replace('<title>评测平台 · 交互演示 v42</title>',
                 '<title>评测平台 · 交互演示 v41.1</title>'),
  'selfcheck.js',
  ['title=v41.1', '侧栏=v42']
));

/* ---- 2. 侧栏版本号不存在 ---- */
results.push(breakAndRun(
  '把侧栏 .sb-ver 的版本号抹掉',
  s => s.replace(/(class="sb-ver"[^>]*>)v42/, '$1（未标版本）'),
  'selfcheck.js',
  ['读不到版本号']
));

/* ---- 3. 版本号没升级（还是 v41.1，两处一致） ---- */
results.push(breakAndRun(
  '两处一致但还停在 v41.1',
  s => s.replace(/<title>评测平台 · 交互演示 v42<\/title>/,
                 '<title>评测平台 · 交互演示 v41.1</title>')
        .replace(/(class="sb-ver"[^>]*>)v42/, '$1v41.1'),
  'selfcheck.js',
  ['侧栏还是 v41.1']
));

/* ---- 4. check_nav：侧栏作用域标题不画任务名 ---- */
results.push(breakAndRun(
  '作用域标题里不写任务名',
  s => s.replace(
    '+ \'<div class="nav-scope-n" title="\' + esc(r.n) + \'">\' + esc(r.n) + \'</div>\'',
    '+ \'<div class="nav-scope-n"></div>\''),
  'check_nav.js',
  ['打开任务后侧栏没有作用域标题的任务名']
));

/* ---- 5. 流程组无条件渲染（回到改动前） ----
   注意这条必须交给 selfcheck，不能交给 check_nav：
   check_nav 一开头就 openRun(3)，流程组那时**本来就该有**，
   破坏与否都量到 1 个 —— 拿它验这条，天生测不出来。
   是我第一条版本写错了靶子，不是实现没问题。下面的写入法就对了。 */
results.push(breakAndRun(
  '流程组在没打开任务时也渲染',
  s => s.replace('if (grp.flow && (!state.runOpen || worker)) return;',
                 'if (grp.flow && worker) return;'),
  'selfcheck.js',
  ['没打开任务时，侧栏不出现任何「一步」']
));

log('');
const pass = results.filter(Boolean).length;
log(`${pass}/${results.length} 条能报警`);
log(pass === results.length ? '反向验证通过：没有恒真断言' : '有断言形同虚设，去修');
process.exit(pass === results.length ? 0 : 1);
