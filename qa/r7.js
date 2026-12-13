/* 反向验证 v43：侧栏重做的三条新断言。
   每一条都必须能真的红，否则就是恒真式。

   这次特别要盯的是「进了任务全局入口收起」那条：
   它是「不该出现」型断言，很容易写成永远为真
   （比如查了个不存在的选择器，length 恒 0 就算通过）。
   所以要破坏成"全局入口照旧显示"，看它到底报不报。
*/
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const F = path.resolve(__dirname, '..', '评测平台Demo.html');
const base = fs.readFileSync(F, 'utf8');
const LOG = path.resolve(__dirname, 'r7.txt');
fs.writeFileSync(LOG, '');

function one(title, mutate, mustShow) {
  const mut = mutate(base);
  if (mut === base) {
    fs.appendFileSync(LOG, `✗ MISS  ${title}  → 破坏没生效（替换没匹配上，注意 CRLF）\n`);
    return false;
  }
  let out = '';
  try {
    fs.writeFileSync(F, mut);
    const r = cp.spawnSync('node', [path.join('.qa', 'selfcheck.js')], {
      encoding: 'utf8', cwd: path.resolve(__dirname, '..'), timeout: 180000
    });
    out = (r.stdout || '') + (r.stderr || '');
  } catch (e) {
    out = 'EXCEPTION: ' + e.message;
  } finally {
    fs.writeFileSync(F, base);   /* 无条件还原 */
  }
  const hit = mustShow.every(k => out.includes(k));
  fs.appendFileSync(LOG, `${hit ? '✓' : '✗ 假绿'}  ${title}  → ${hit ? '报警' : '没报警'}\n`);
  if (!hit) {
    fs.appendFileSync(LOG, `      想看到: ${JSON.stringify(mustShow)}\n`);
    const fails = out.split('\n').filter(l => l.trim().startsWith('✗'));
    fs.appendFileSync(LOG, `      实际失败项: ${fails.length ? fails.join(' | ') : '（一条都没红）'}\n`);
  }
  return hit;
}

const rs = [];

/* 1. 全局入口在任务内照旧显示（回到 v42 的写法：不 return） */
rs.push(one('进了任务，全局入口照旧显示',
  s => s.replace("    if (!grp.flow && state.runOpen && !worker) return;",
                 "    if (false && !grp.flow && state.runOpen && !worker) return;"),
  ['全局入口']));

/* 2. 把「这个任务的 4 步」分组标题加回去 */
rs.push(one('把「这个任务的 4 步」分组标题加回去',
  s => s.replace("      html += navScopeHTML();",
                 "      html += navScopeHTML();\n      html += '<div class=\"nav-g\">这个任务的 4 步</div>';"),
  ['分组标题']));

/* 3. 砍掉任务名标题，只留返回按钮 —— 那等于没有层级 */
rs.push(one('任务名标题砍掉，只留返回按钮',
  s => s.replace("+ '<div class=\"nav-scope-n\" title=\"' + esc(r.n) + '\">' + esc(r.n) + '</div>'",
                 "+ ''"),
  ['任务名']));

/* 4. 全局入口收起，但也不给出口 —— 变成死胡同 */
rs.push(one('收起全局入口，同时不给「← 评测任务」出口',
  s => s.replace("      html += navScopeHTML();", "      html += '';"),
  ['出口']));

fs.appendFileSync(LOG, '\n');
const pass = rs.filter(Boolean).length;
fs.appendFileSync(LOG, `${pass}/${rs.length} 条能报警\n`);
fs.appendFileSync(LOG, pass === rs.length ? '反向验证通过\n' : '有断言形同虚设，去修\n');
console.log(fs.readFileSync(LOG, 'utf8'));
process.exit(pass === rs.length ? 0 : 1);
