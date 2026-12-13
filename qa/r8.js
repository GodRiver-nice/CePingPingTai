/* 反向验证 check_nav 的两条新判定（v43）。
   重点：「全局入口泄漏=0」是"不该出现"型检查，最容易写成恒真——
   比如查了个空集合，length 恒 0 就算通过。必须破坏成"泄漏存在"看它报不报。
   注意 check_nav 是真的开浏览器跑的，一次约 40 秒，别并发。 */
const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const F = path.resolve(__dirname, '..', '评测平台Demo.html');
const base = fs.readFileSync(F, 'utf8');
const LOG = path.resolve(__dirname, 'r8.txt'); fs.writeFileSync(LOG, '');

function one(title, mutate, mustShow) {
  const mut = mutate(base);
  if (mut === base) { fs.appendFileSync(LOG, `✗ MISS  ${title} → 破坏没生效\n`); return false; }
  let out = '';
  try {
    fs.writeFileSync(F, mut);
    const r = cp.spawnSync('node', [path.join('.qa','check_nav.js')],
      { encoding:'utf8', cwd: path.resolve(__dirname,'..'), timeout: 300000 });
    out = (r.stdout||'') + (r.stderr||'');
  } catch(e) { out = 'EXCEPTION: '+e.message; }
  finally { fs.writeFileSync(F, base); }
  const hit = mustShow.every(k => out.includes(k));
  fs.appendFileSync(LOG, `${hit?'✓':'✗ 假绿'}  ${title} → ${hit?'报警':'没报警'}\n`);
  if (!hit) {
    fs.appendFileSync(LOG, `      想看到: ${JSON.stringify(mustShow)}\n`);
    fs.appendFileSync(LOG, `      实际: ${out.split('\n').filter(l=>/侧栏作用域/.test(l)).slice(0,2).join(' | ')}\n`);
  }
  return hit;
}
const rs = [];
/* 1. 全局入口泄漏 */
rs.push(one('进了任务，全局入口照旧显示',
  s => s.replace("    if (!grp.flow && state.runOpen && !worker) return;",
                 "    if (false && !grp.flow && state.runOpen && !worker) return;"),
  ['全局入口']));
/* 2. 步骤不渲染了。
   注意不能用「html += navScopeHTML() 换成空」来造这个场景：
   那只是不画任务名，4 个步骤照样渲染（实测 步骤=4、作用域=(无)），
   破坏没打中要测的东西 → 假绿。要让它真的不画步骤，就把整个流程组跳过。 */
rs.push(one('进了任务但流程组不渲染',
  s => s.replace("    if (grp.flow && (!state.runOpen || worker)) return;",
                 "    if (grp.flow) return;"),
  ['带编号的步骤是 0 个']));
fs.appendFileSync(LOG, '\n');
const pass = rs.filter(Boolean).length;
fs.appendFileSync(LOG, `${pass}/${rs.length} 条能报警\n`);
console.log(fs.readFileSync(LOG,'utf8'));
process.exit(pass===rs.length?0:1);
