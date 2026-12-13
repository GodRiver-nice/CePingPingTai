/* 反向验证「手机顶栏拿得到页名」这条。
   破坏方式：让 vis 的过滤把当前页排掉（模拟我改规则时漏想的那种情况），
   顶栏就会回退成「评测平台」，断言必须红。 */
const fs=require('fs'), path=require('path'), cp=require('child_process');
const F=path.resolve(__dirname,'..','评测平台Demo.html');
const base=fs.readFileSync(F,'utf8');
let out='';
const mut=base.replace("  var cur = vis.filter(function(n){ return n[0] === state.page; })[0];",
                       "  var cur = null;");
if(mut===base){ console.log('✗ MISS 破坏没生效'); process.exit(1); }
try{
  fs.writeFileSync(F,mut);
  const r=cp.spawnSync('node',[path.join('.qa','selfcheck.js')],
    {encoding:'utf8',cwd:path.resolve(__dirname,'..'),timeout:180000});
  out=(r.stdout||'')+(r.stderr||'');
}catch(e){ out='EXCEPTION: '+e.message; }
finally{ fs.writeFileSync(F,base); }
const hit=out.includes('顶栏拿不到页名');
console.log(hit?'✓ 报警':'✗ 假绿  没报警');
if(!hit) console.log(out.split('\n').filter(l=>l.trim().startsWith('✗')).join(' | ')||'（一条都没红）');
process.exit(hit?0:1);
