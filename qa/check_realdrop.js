/* 真拖真放：进入 → 移动 → 在表头上松手 → 看这一列有没有真的拿到文件 */
const path=require('path'); const {spawn}=require('child_process');
const http=require('http'); const ws=require('ws');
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
const FILE=path.resolve(__dirname,'..','评测平台Demo.html');
const PORT=9880+Math.floor(Math.random()*50);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const chrome=spawn(EXE,['--headless','--disable-gpu','--no-sandbox','--remote-debugging-port='+PORT,
 '--user-data-dir='+path.join(require('os').tmpdir(),'qa-rdp'+PORT),'about:blank'],{stdio:'ignore'});
const get=p=>new Promise((res,rej)=>http.get({host:'127.0.0.1',port:PORT,path:p},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res(JSON.parse(b)))}).on('error',rej));
(async()=>{
  let tabs=null; for(let i=0;i<60;i++){try{tabs=await get('/json/list');break}catch(e){await sleep(120)}}
  const sock=new ws(tabs.find(t=>t.type==='page').webSocketDebuggerUrl,{perMessageDeflate:false});
  let id=0; const Q=new Map();
  const send=(m,p)=>new Promise(r=>{const i=++id;Q.set(i,r);sock.send(JSON.stringify({id:i,method:m,params:p||{}}))});
  await new Promise(r=>sock.on('open',r));
  sock.on('message',m=>{const o=JSON.parse(m);if(o.id&&Q.has(o.id)){Q.get(o.id)(o.result||o);Q.delete(o.id)}});
  await send('Page.enable'); await send('Runtime.enable');
  const js=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception&&r.exceptionDetails.exception.description);return r.result.value};
  const url='file:///'+FILE.replace(/\\/g,'/').replace(/^\/+/,'');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url}); await sleep(720);
  await js(`(async function(){var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
    setRole('admin'); go('import'); await w(360);
    document.querySelectorAll('.toast').forEach(function(t){t.remove();});return 1;})()`);

  const geo=await js(`(function(){var th=document.querySelectorAll('.imp-tbl th')[1];
    var d=th.querySelector('.h-drop'); var r=(d||th).getBoundingClientRect();
    return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};})()`);

  const data={items:[],files:['C:/tmp/qa.csv'],dragOperationsMask:1};
  const dataEmpty={items:[],files:[],dragOperationsMask:1};

  // 真实序列：从空白处进入，移到表头上，再放下
  await send('Input.dispatchDragEvent',{type:'dragEnter',x:700,y:150,data});
  await sleep(90);
  await send('Input.dispatchDragEvent',{type:'dragOver',x:700,y:200,data});
  await sleep(90);
  await send('Input.dispatchDragEvent',{type:'dragOver',x:geo.x,y:geo.y,data});
  await sleep(150);
  const before=await js(`({dragging:document.body.classList.contains('dragging'),
    litDrops:[].filter.call(document.querySelectorAll('.h-drop'),function(e){return e.classList.contains('over');}).length,
    hotText:(document.querySelector('.h-drop .dz-hot')||{}).innerText||''})`);

  await send('Input.dispatchDragEvent',{type:'drop',x:geo.x,y:geo.y,data});
  await sleep(400);
  // 读这一列现在的来源
  const after=await js(`(function(){
    var c=visibleCols()[1];
    var th=[].slice.call(document.querySelectorAll('.imp-tbl th'))[1];
    return {own:(state.impOwn||{})[c.k]||null, thText:th.innerText.replace(/\\n/g,'|').slice(0,90),
            stillDragging:document.body.classList.contains('dragging')};})()`);

  console.log('DROP_AT  ',JSON.stringify(geo));
  console.log('BEFORE   ',JSON.stringify(before));
  console.log('AFTER    ',JSON.stringify(after));

  sock.close(); chrome.kill(); setTimeout(()=>process.exit(0),200);
})().catch(e=>{console.log('ERR',e.message);chrome.kill();process.exit(1)});
