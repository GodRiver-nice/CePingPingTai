/* 反向验证 v43 三条新断言（含"单项分组不画标题"）。
   最后一条最容易被写成恒真：它查"分组标题数量为 0"，
   如果 nav 查询本身写错，空集合 length 也是 0，看着永远通过。 */
const fs=require('fs'), path=require('path'), cp=require('child_process');
const F=path.resolve(__dirname,'..','评测平台Demo.html');
const base=fs.readFileSync(F,'utf8');
const LOG=path.resolve(__dirname,'r9.txt'); fs.writeFileSync(LOG,'');
function one(title, mutate, mustShow){
  const mut=mutate(base);
  if(mut===base){ fs.appendFileSync(LOG,`✗ MISS  ${title} → 破坏没生效\n`); return false; }
  let out='';
  try{
    fs.writeFileSync(F,mut);
    const r=cp.spawnSync('node',[path.join('.qa','selfcheck.js')],
      {encoding:'utf8',cwd:path.resolve(__dirname,'..'),timeout:180000});
    out=(r.stdout||'')+(r.stderr||'');
  }catch(e){ out='EXCEPTION: '+e.message; }
  finally{ fs.writeFileSync(F,base); }
  const hit=mustShow.every(k=>out.includes(k));
  fs.appendFileSync(LOG,`${hit?'✓':'✗ 假绿'}  ${title} → ${hit?'报警':'没报警'}\n`);
  if(!hit){
    fs.appendFileSync(LOG,`      想看到: ${JSON.stringify(mustShow)}\n`);
    const f=out.split('\n').filter(l=>l.trim().startsWith('✗'));
    fs.appendFileSync(LOG,`      实际: ${f.length?f.join(' | '):'（一条都没红）'}\n`);
  }
  return hit;
}
const rs=[];
rs.push(one('单项分组也画标题（回到 v42）',
  s=>s.replace("    } else if (grp.g && !worker && items.length > 1){",
               "    } else if (grp.g && !worker){"),
  ['还有分组标题']));
rs.push(one('把「这个任务的 4 步」分组标题加回去',
  s=>s.replace("      html += navScopeHTML();",
               "      html += navScopeHTML();\n      html += '<div class=\"nav-g\">这个任务的 4 步</div>';"),
  ['分组标题']));
rs.push(one('版本号停在 v42',
  s=>s.replace(/(class="sb-ver"[^>]*>)v43/,'$1v42').replace('<title>评测平台 · 交互演示 v43</title>','<title>评测平台 · 交互演示 v42</title>'),
  ['侧栏还是 v42']));
fs.appendFileSync(LOG,'\n');
const pass=rs.filter(Boolean).length;
fs.appendFileSync(LOG,`${pass}/${rs.length} 条能报警\n`);
console.log(fs.readFileSync(LOG,'utf8'));
process.exit(pass===rs.length?0:1);
