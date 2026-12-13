/* v40 真浏览器：任务作用域是否真的对齐。
   这一组查的不是排版，是「页面说的和实际数据是不是同一个任务」——
   jsdom 里能查状态，但只有真浏览器能确认页面上印出来的字也跟着变了。 */
const path=require('path');const {spawn}=require('child_process');
const http=require('http');const ws=require('ws');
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
const FILE=process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname,'..','评测平台Demo.html');
const PORT=9700+Math.floor(Math.random()*60);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const chrome=spawn(EXE,['--headless','--disable-gpu','--no-sandbox','--remote-debugging-port='+PORT,
 '--user-data-dir='+path.join(require('os').tmpdir(),'qa-sc'+PORT),'about:blank'],{stdio:'ignore'});
const get=p=>new Promise((res,rej)=>http.get({host:'127.0.0.1',port:PORT,path:p},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res(JSON.parse(b)));}).on('error',rej));
(async()=>{
 let tabs=null;for(let i=0;i<60;i++){try{tabs=await get('/json/list');break;}catch(e){await sleep(120);}}
 const sock=new ws(tabs.find(t=>t.type==='page').webSocketDebuggerUrl,{perMessageDeflate:false});
 let id=0;const Q=new Map();
 const send=(m,p)=>new Promise(r=>{const i=++id;Q.set(i,r);sock.send(JSON.stringify({id:i,method:m,params:p||{}}));});
 await new Promise(r=>sock.on('open',r));
 sock.on('message',m=>{const o=JSON.parse(m);if(o.id&&Q.has(o.id)){Q.get(o.id)(o.result||o);Q.delete(o.id);}});
 await send('Page.enable');await send('Runtime.enable');
 const js=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
   if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception.description); return r.result.value;};
 const url='file:///'+FILE.replace(/\\/g,'/').replace(/^\/+/, '');
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await send('Page.navigate',{url});await sleep(700);

 let bad=0; const chk=(name,ok,note)=>{ if(!ok){bad++;console.log('✗ '+name+(note?'  → '+note:''));} else console.log('✓ '+name); };

 /* 1. 未选任务时进报告被拦 */
 const g1=await js(`(function(){ setRole('admin'); state.runOpen=false; state.page='overview'; go('report');
   return {page:state.page, toast:document.getElementById('toast').textContent}; })()`);
 chk('未选任务点报告 → 停在任务列表', g1.page==='runs', '实际 '+g1.page);
 chk('拦下时说明了原因', /任务/.test(g1.toast)&&/选|先/.test(g1.toast), g1.toast);

 /* 2. 打开任务后进去，页面上印的是这个任务名 */
 const g2=await js(`(function(){ openRun(3); var bar=document.querySelector('.runbar');
   return {page:state.page, bar:(bar?bar.textContent:'').replace(/\\s+/g,' ').trim(),
           head:(document.querySelector('.page-head .sub')||{}).textContent||'',
           cfg:(document.querySelector('.cfgline')||{}).textContent||''}; })()`);
 chk('点「打开」直接进标注台', g2.page==='annotate', '实际 '+g2.page);
 chk('任务条印着任务名', g2.bar.includes('Agent 退款链路回归'), g2.bar);
 chk('标注台基线是任务登记的 agent-0.8', g2.cfg.includes('agent-0.8'), g2.cfg.slice(0,60));

 /* 3. 报告页的基线与任务一致（不是数据集那句 v0.8 线上版） */
 const g3=await js(`(function(){ go('report');
   var sub=(document.querySelector('.page-head .sub')||{}).textContent||'';
   return { sub:sub, want:RUNS[3].b }; })()`);
 chk('报告页基线 = 任务登记的基线', g3.sub.includes(g3.want), g3.sub.slice(0,70));
 chk('报告页不再写数据集那句 v0.8 线上版', !g3.sub.includes('v0.8 线上版'), g3.sub.slice(0,70));

 /* 4. 任务内切数据集：必须被拒，且不换任务
       —— v46 把契约反过来了。原来这两条断言保护的是
       「切表 → 任务跟着切到那张表上的任务」，也就是让 state.run 跟着变。
       但用户点的是"看另一张表"，实际发生的是"正在评的任务被换掉"，
       页面上只有 chip 高亮换一格，没有任何提示（实测 run0 → run2）。
       任务与数据集由 RUNS[i].wsIdx 绑定，换数据集等于换任务，
       唯一正确的入口是回任务中心重新选。 */
 const g4=await js(`(function(){
   state.runOpen=true; state.run=3; state.ws=RUNS[3].wsIdx; go('annotate');
   var before={run:state.run, bar:((document.querySelector('.runbar .rb-name')||{}).textContent||'')};
   switchWS(0);
   return { before:before, after:{run:state.run, ws:state.ws,
            bar:((document.querySelector('.runbar .rb-name')||{}).textContent||'')},
            msg:(document.getElementById('toast')||{}).textContent||'' }; })()`);
 chk('任务内切数据集不会换掉正在评的任务', g4.after.run===g4.before.run,
     `run ${g4.before.run} → ${g4.after.run}`);
 chk('任务内切数据集不会改任务条上的名字', g4.after.bar===g4.before.bar,
     `「${g4.before.bar}」→「${g4.after.bar}」`);
 chk('拒绝时说明了原因和该去哪换', /数据集/.test(g4.msg)&&/任务中心|重新选|选另一个/.test(g4.msg),
     '提示：'+g4.msg.slice(0,60));

 /* 5. 任务条返回 → 回列表 → 守卫重新生效 */
 const g5=await js(`(function(){ var b=document.querySelector('.runbar .rb-back'); b.click();
   var p1=state.page; state.page='overview'; go('report');
   return { afterBack:p1, afterGuard:state.page }; })()`);
 chk('点任务条返回 → 回任务中心', g5.afterBack==='runs', '实际 '+g5.afterBack);
 chk('回收后守卫重新生效', g5.afterGuard==='runs', '实际 '+g5.afterGuard);

 /* 6. 标注员那条路 */
 const g6=await js(`(function(){ setRole('worker'); state.run=0; state.runOpen=false;
   startTask('T-1038');
   return { run:state.run, ws:state.ws, runWs:RUNS[state.run].wsIdx }; })()`);
 chk('标注员开 Agent 批次 → 任务是 Agent 那个', g6.runWs===g6.ws, `ws=${g6.ws} 任务属于 ws=${g6.runWs}`);
 chk('标注员开 Agent 批次 → 不是任务 0', g6.run!==0, '实际任务'+g6.run);

 /* 7. rail 打勾跟真实进度。
       下标按 railIdxOf('annotate') 反查，不写死 it[3]：
       五步时「标注」是第 4 格，四步后变成第 3 格，
       写死的下标会去查「报告」那格——照样能通过，但查的不是它。 */
 const g7=await js(`(function(){ setRole('admin'); state.run=2; state.runOpen=true; state.ws=RUNS[2].wsIdx;
   go('report'); var it=document.querySelectorAll('.rail-i');
   var at=railIdxOf('annotate');
   return { p:RUNS[2].p, at:at, done:it[at].className.indexOf('done')>=0 }; })()`);
 chk('执行中 64% 的任务，标注那一步不打勾', g7.p>=100 || !g7.done, `进度${g7.p}% 但第${g7.at+1}格「标注」打了勾`);

 console.log(bad?`\n${bad} 项不通过`:'\n全部通过');
 chrome.kill(); process.exit(bad?1:0);
})().catch(e=>{console.error(e);try{chrome.kill();}catch(_){};process.exit(1);});
