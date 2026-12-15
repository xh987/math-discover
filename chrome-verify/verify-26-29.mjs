import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, outDir, requireChrome } from "./_env.mjs";

/*
 * 第 26–29 站验收：4 站 × 5 关 × 3 轮 = 60 轮（375×667，真实 CDP 触摸）
 * 配方文件：chrome-verify/recipes-26-29.json
 *   默认按配方回放（每轮一条动作序列），配方缺失的轮次退回搜索并把结果写回配方。
 *   --record：强制重新搜索并覆盖配方。
 * 退出码：0 = 60/60 且无 P0/P1；1 = 有未通过项。
 */
const OUTROOT = outDir("26-29");
const PORT = 9951;
const PROFILE = path.join(OUTROOT, `profile-${Date.now()}`);
const RECIPES_FILE = path.join(ROOT, "chrome-verify/recipes-26-29.json");
const RECORD = process.argv.includes("--record");
const recipes = fs.existsSync(RECIPES_FILE) ? JSON.parse(fs.readFileSync(RECIPES_FILE, "utf8")) : { version: 1, rounds: {} };
if (!recipes.rounds) recipes.rounds = {};
const keyOf = (no, id, round) => `${no}/${id}/${round}`;
let recipesDirty = false;
const FILES = {
  "26": "数学发明家-第26站-变化有多快.html",
  "27": "数学发明家-第27站-切线.html",
  "28": "数学发明家-第28站-导数.html",
  "29": "数学发明家-第29站-累积.html"
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(requireChrome(), ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "--mute-audio", "about:blank"], { stdio: "ignore" });

async function http(u){ for(let i=0;i<120;i++){ try{ return await (await fetch(u)).json(); }catch{ await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl){ this.ws=new WebSocket(wsUrl); this.id=0; this.pending=new Map(); this.events=[]; this.ready=new Promise((res,rej)=>{ this.ws.onopen=res; this.ws.onerror=rej; this.ws.onmessage=ev=>{ const m=JSON.parse(ev.data); if(m.id&&this.pending.has(m.id)){ const {resolve,reject}=this.pending.get(m.id); this.pending.delete(m.id); m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result); } else if(m.method) this.events.push(m); }; }); }
  async send(method, params={}){ await this.ready; const id=++this.id; return new Promise((res,rej)=>{ this.pending.set(id,{resolve:res,reject:rej}); this.ws.send(JSON.stringify({id,method,params})); setTimeout(()=>{ if(this.pending.has(id)){ this.pending.delete(id); rej(new Error("TO "+method)); } },25000); }); }
}
let cdp;
const consoleErrors=[], consoleWarnings=[];
async function ev(expr){ const r=await cdp.send("Runtime.evaluate",{expression:expr,returnByValue:true,userGesture:true}); if(r.exceptionDetails) return {__error:(r.exceptionDetails.exception&&r.exceptionDetails.exception.description)||JSON.stringify(r.exceptionDetails).slice(0,300)}; return r.result.value; }
const unlocked = async()=> (await ev(`(()=>{const b=document.querySelector('#mainBtn');return !!b&&!b.disabled})()`))===true;

async function tSend(type, touchPoints){ try{ await cdp.send("Input.dispatchTouchEvent",{type,touchPoints}); return true; }catch{ return false; } }
async function touchDragPath(points, steps=10, checkUnlock=false){
  if(!points||!points.length) return false;
  await tSend("touchEnd",[]);
  const p0=points[0];
  if(!await tSend("touchStart",[{x:p0.x,y:p0.y,id:1,radiusX:6,radiusY:6,force:1}])) return false;
  for(let seg=1;seg<points.length;seg++){
    const a=points[seg-1], b=points[seg];
    for(let i=1;i<=steps;i++){
      const t=i/steps;
      if(!await tSend("touchMove",[{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,id:1,radiusX:6,radiusY:6,force:1}])) break;
      await sleep(11);
      if(checkUnlock && await unlocked()){ await tSend("touchEnd",[]); return true; }
    }
  }
  await sleep(30); await tSend("touchEnd",[]); await sleep(120);
  return checkUnlock ? await unlocked() : false;
}
async function tapEl(expr){
  const r=await ev(`(()=>{const el=${expr};if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();if(b.width<1||b.height<1)return null;return{x:b.left+b.width/2,y:b.top+b.height/2};})()`);
  if(!r||r.__error) return false;
  await tSend("touchEnd",[]);
  await tSend("touchStart",[{x:r.x,y:r.y,id:1,radiusX:6,radiusY:6,force:1}]);
  await sleep(40); await tSend("touchEnd",[]); await sleep(140);
  return true;
}
const tapSel = sel => tapEl(`document.querySelector(${JSON.stringify(sel)})`);

function xOfValue(info,v){ return info.l+9+(v-info.min)/(info.max-info.min||1)*(info.w-18); }
async function rangeInfo(sel){ return await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height,min:+el.min,max:+el.max,step:+el.step,v:+el.value};})()`); }
async function scanRange(sel){
  const info=await rangeInfo(sel);
  if(!info||info.__error||info.w<5) return false;
  const y=info.t+info.h/2, N=28;
  const pts=[{x:xOfValue(info,info.v),y}];
  for(let i=0;i<=N;i++) pts.push({x:xOfValue(info,info.min+(info.max-info.min)*i/N),y});
  for(let i=0;i<=N;i++) pts.push({x:xOfValue(info,info.max-(info.max-info.min)*i/N),y});
  return await touchDragPath(pts,2,true);
}
async function dragRangeTo(sel,v){
  const info=await rangeInfo(sel);
  if(!info||info.__error||info.w<5) return false;
  const y=info.t+info.h/2;
  await touchDragPath([{x:xOfValue(info,info.v),y},{x:xOfValue(info,v),y}],4,false);
  return true;
}
/* 连续扫过整条滑杆，返回首次达标时的取值（null = 没扫到）。
   必须连续拖动：离散跳步会跳过那段只有 1~2px 宽的达标窗口。 */
async function sweepRange(sel){
  const info=await rangeInfo(sel);
  if(!info||info.__error||info.w<5) return null;
  const y=info.t+info.h/2, N=40;
  const pts=[{x:xOfValue(info,info.v),y}];
  for(let i=0;i<=N;i++) pts.push({x:xOfValue(info,info.min+(info.max-info.min)*i/N),y});
  for(let i=0;i<=N;i++) pts.push({x:xOfValue(info,info.max-(info.max-info.min)*i/N),y});
  await tSend("touchEnd",[]);
  if(!await tSend("touchStart",[{x:pts[0].x,y:pts[0].y,id:1,radiusX:6,radiusY:6,force:1}])) return null;
  for(let seg=1;seg<pts.length;seg++){
    const a=pts[seg-1],b=pts[seg];
    for(let i=1;i<=3;i++){
      const t=i/3;
      await tSend("touchMove",[{x:a.x+(b.x-a.x)*t,y,id:1,radiusX:6,radiusY:6,force:1}]);
      await sleep(12);
      if(await unlocked()){
        const now=await rangeInfo(sel);
        await tSend("touchEnd",[]); await sleep(120);
        return now&&!now.__error?+now.v:null;
      }
    }
  }
  await tSend("touchEnd",[]); await sleep(120);
  return null;
}
/* 按配方回放滑杆：连续拖到目标值（途中一定经过原达标点） */
async function sweepRangeTo(sel,target){
  const info=await rangeInfo(sel);
  if(!info||info.__error||info.w<5) return false;
  const y=info.t+info.h/2, N=30;
  const pts=[{x:xOfValue(info,info.v),y}];
  for(let i=0;i<=N;i++) pts.push({x:xOfValue(info,info.min+(info.max-info.min)*i/N),y});
  pts.push({x:xOfValue(info,target),y});
  await touchDragPath(pts,3,false);
  return true;
}
async function svgBox(){ return await ev(`(()=>{const s=document.querySelector('#stageInner svg');if(!s)return null;s.scrollIntoView({block:'center'});const b=s.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height};})()`); }
/* 沿路径蛇形扫，返回首次达标的段索引（-1 = 没扫到） */
async function touchSweep(points,steps){
  await tSend("touchEnd",[]);
  const p0=points[0];
  if(!await tSend("touchStart",[{x:p0.x,y:p0.y,id:1,radiusX:6,radiusY:6,force:1}])) return -1;
  for(let seg=1;seg<points.length;seg++){
    const a=points[seg-1],b=points[seg];
    for(let i=1;i<=steps;i++){
      const t=i/steps;
      await tSend("touchMove",[{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,id:1,radiusX:6,radiusY:6,force:1}]);
      await sleep(11);
      if(await unlocked()){ await tSend("touchEnd",[]); return seg; }
    }
  }
  await sleep(30); await tSend("touchEnd",[]); await sleep(120);
  return -1;
}
/* 回放配方：用真实触摸执行一条动作序列；首个手势偶尔会被丢掉，没达标就整条重放一次 */
async function applyActions(actions){
  const log=[];
  await sleep(220);
  for(let pass=0;pass<2;pass++){
    for(const a of actions||[]){
      if(a.type==="tap"){ await tapSel(a.sel); }
      else if(a.type==="seg"){ await tapEl(`document.querySelectorAll('#stageInner .seg')[${a.index}]`); }
      else if(a.type==="pair"){
        await tapEl(`document.querySelector('#stageInner [data-f="${a.f}"]')`);
        await tapEl(`document.querySelector('#stageInner [data-d="${a.d}"]')`);
      }
      else if(a.type==="range"){ await sweepRangeTo(a.sel,a.value); }
      else if(a.type==="path"){
        const box=await svgBox();
        if(box&&!box.__error&&box.w>10){
          await touchDragPath(a.points.map(p=>({x:box.l+p[0]*box.w,y:box.t+p[1]*box.h})),a.steps||2,false);
        }
      }
      log.push(a.type+(a.index!==undefined?":"+a.index:""));
    }
    await sleep(200);
    if(await unlocked()) return {ok:true,log,source:"recipe"};
  }
  return {ok:false,log,source:"recipe"};
}
async function readoutText(){ return await ev(`(()=>{
  const r=[...document.querySelectorAll('#stageInner .readouts')].map(e=>(e.innerText||'').replace(/\\n/g,' ').trim()).filter(Boolean);
  return r.join(' | ') || (document.querySelector('#stageInner')?.innerText||'').replace(/\\n/g,' ').trim().slice(0,240);
})()`); }
async function state(){ return await ev(`(()=>{const q=s=>document.querySelector(s);const b=q('#mainBtn'),fb=q('#feedback');
  return {btnDisabled:b?!!b.disabled:null,btnText:b?(b.innerText||'').trim():'',feedback:fb?(fb.innerText||'').trim():'',
    feedbackGood:fb?fb.classList.contains('good'):false,rounds:document.querySelectorAll('.rounds i').length,
    round:window.__mathStation?.state?.round,level:window.__mathStation?.state?.current,
    completed:window.__mathStation?.state?.completed?.size,
    why:(q('.why-block')?.innerText||'').trim(),again:(q('.why-again')?.innerText||'').trim(),
    goal:(q('.goal')?.innerText||'').trim(),hasOverlay:!!q('#overlay.show')};})()`); }
async function overflow(){ return await ev(`(()=>{const d=document.scrollingElement;return Math.max(0,d.scrollWidth-d.clientWidth);})()`); }
/* 答对后布局：内部残余滚动、说明面板是否遮挡滑杆/反馈条 */
async function answerLayout(){ return await ev(`(()=>{
  const sc=document.querySelector('.level-scroll'), w=document.querySelector('.why-block');
  const r=document.querySelector('#stageInner input[type=range]')||document.querySelector('.stage input[type=range]');
  const fb=document.querySelector('#feedback');
  const rect=e=>e?e.getBoundingClientRect():null;
  const cover=(a,b)=>(a&&b)?Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)):0;
  const wb=rect(w), rb=rect(r), fbb=rect(fb);
  return {residual:sc?Math.max(0,sc.scrollHeight-sc.clientHeight):0, scrollTop:sc?Math.round(sc.scrollTop):0,
    whyCoverRange:Math.round(cover(rb,wb)), whyCoverFeedback:Math.round(cover(fbb,wb)), rangeHeight:rb?Math.round(rb.height):0};})()`); }
async function controls(){ return await ev(`(()=>({
  ranges:[...document.querySelectorAll('#stageInner input[type=range]')].map(e=>e.id),
  segs:document.querySelectorAll('#stageInner .seg').length,
  pcards:document.querySelectorAll('#stageInner .pcard').length,
  svg:!!document.querySelector('#stageInner svg'),
  goal:(document.querySelector('.goal')?.innerText||'').trim()
}))()`); }

/* 有配方按配方回放；回放没达标就退回搜索并更新配方。没有配方（或 --record）直接搜索。 */
async function solveRound(recipe){
  if(recipe && !RECORD){
    const r=await applyActions(recipe.actions);
    if(r.ok) return r;
    r.source="recipe-miss";
    const s=await searchRound();
    s.source=s.ok?"recipe-fixed":"search";
    return s;
  }
  return await searchRound();
}
async function searchRound(){
  const c=await controls();
  const log=[];
  /* acts 记录本轮实际执行过的全部动作：多选型关卡（先选段数再选值）只记最后一次是回放不出来的 */
  const acts=[];
  if(c.pcards){
    const fs=await ev(`[...document.querySelectorAll('#stageInner [data-f]')].map(e=>e.dataset.f)`);
    const ds=await ev(`[...document.querySelectorAll('#stageInner [data-d]')].map(e=>e.dataset.d)`);
    for(const f of fs){
      for(const d of ds){
        if(await unlocked()) return {ok:true,log,recipe:{actions:acts}};
        await tapEl(`document.querySelector('#stageInner [data-f="${f}"]')`);
        await tapEl(`document.querySelector('#stageInner [data-d="${d}"]')`);
        log.push("pair:"+f+"-"+d); acts.push({type:"pair",f,d});
        if(await unlocked()) return {ok:true,log,recipe:{actions:acts}};
      }
    }
    return {ok:await unlocked(),log};
  }
  const segN=await ev(`document.querySelectorAll('#stageInner .seg').length`);
  for(let i=0;i<segN;i++){
    await tapEl(`document.querySelectorAll('#stageInner .seg')[${i}]`);
    log.push("seg:"+i); acts.push({type:"seg",index:i});
    if(await unlocked()) return {ok:true,log,recipe:{actions:acts}};
  }
  const ranges=await ev(`[...document.querySelectorAll('#stageInner input[type=range]')].map(e=>e.id)`);
  for(const rid of ranges){
    if(await unlocked()) return {ok:true,log,recipe:{actions:acts}};
    const v=await sweepRange('#'+rid);
    log.push("range:"+rid+"="+(v===null?"miss":v.toFixed(3)));
    if(v!==null){ acts.push({type:"range",sel:'#'+rid,value:v}); return {ok:true,log,recipe:{actions:acts}}; }
  }
  if(await unlocked()) return {ok:true,log,recipe:{actions:acts}};
  const box=await svgBox();
  if(box&&!box.__error&&box.w>10){
    const rows=17, cols=31, pts=[];
    for(let r=0;r<rows;r++){
      const y=box.t+(r+0.5)/rows*box.h;
      for(let k=0;k<cols;k++){
        const cc=(r%2===0)?k:(cols-1-k);
        const x=box.l+(cc+0.5)/cols*box.w;
        pts.push({x,y});
      }
    }
    const at=await touchSweep(pts,2);
    log.push("svg-sweep"+(at>=0?":"+(at+1):""));
    if(at>=0){
      const used=pts.slice(0,at+1).map(p=>[+((p.x-box.l)/box.w).toFixed(4),+((p.y-box.t)/box.h).toFixed(4)]);
      acts.push({type:"path",points:used,steps:2});
      return {ok:true,log,recipe:{actions:acts}};
    }
  }
  return {ok:await unlocked(),log};
}

/* 点站点卡片进入关卡：等关卡壳渲染完（圆点 3 个 + 主按钮存在），失败重试 */
async function enterLevel(id){
  for(let attempt=0;attempt<3;attempt++){
    await tapSel(`.station[data-id="${id}"]`);
    for(let k=0;k<18;k++){
      await sleep(120);
      const ok=await ev(`document.querySelectorAll('.rounds i').length===3 && !!document.querySelector('#mainBtn')`);
      if(ok===true) return true;
    }
  }
  return false;
}
/* 点主按钮进入下一轮：轮次没变就重试（headless 下触摸事件偶尔会丢） */
async function advanceRound(expected){
  for(let attempt=0;attempt<3;attempt++){
    await tapSel('#mainBtn');
    for(let k=0;k<14;k++){
      await sleep(120);
      const st=await state();
      if(st.hasOverlay) return false;
      if(st.round===expected) return true;
    }
  }
  return false;
}
async function waitOverlay(){
  for(let attempt=0;attempt<3;attempt++){
    await tapSel('#mainBtn');
    for(let k=0;k<16;k++){
      await sleep(120);
      if(await ev(`!!document.querySelector('#overlay.show')`)) return true;
    }
  }
  return false;
}

async function modalAudit(){ return await ev(`(()=>{const c=document.querySelector('#overlay .completion');if(!c)return null;const r=c.getBoundingClientRect();
  const btns=[...c.querySelectorAll('button')];
  return {present:true,hasKicker:!!c.querySelector('.comp-kicker'),hasBadge:!!c.querySelector('.comp-badge'),hasTitle:!!c.querySelector('h2'),
    hasBody:!!c.querySelector('.comp-body'),hasTakeaway:!!c.querySelector('.takeaway'),hasNext:!!c.querySelector('#compNext'),
    hasWhy:(c.innerText||'').includes('这说明什么'),hasAgain:btns.some(b=>/换个数字再来一次|再玩一次/.test(b.textContent||'')),
    needScroll:c.scrollHeight>c.clientHeight+1,
    fits:(r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1)};})()`); }

async function navigate(file){
  const url="file://"+encodeURI(path.join(ROOT,file)).replace(/#/g,"%23");
  await cdp.send("Page.navigate",{url});
  for(let i=0;i<120;i++){ try{ if(await ev("document.readyState")==="complete") break; }catch{} await sleep(80); }
  await ev("localStorage.clear()");
  await cdp.send("Page.reload",{ignoreCache:true});
  for(let i=0;i<120;i++){ try{ if(await ev("document.readyState")==="complete") break; }catch{} await sleep(80); }
  await sleep(400); cdp.events.length=0;
}

async function verifyStation(no){
  const file=FILES[no];
  consoleErrors.length=0; consoleWarnings.length=0;
  const rec={station:no,file,levels:[],issues:[],home:null,progress:null,console:null,roundsTotal:0,roundsOk:0,entrySolved:0};
  const add=(sev,msg,where)=>rec.issues.push({sev,msg,where});
  await navigate(file);
  rec.home=await ev(`(()=>({stations:document.querySelectorAll('.station').length,label:(document.querySelector('.progress-label')?.textContent||'').trim()}))()`);
  if(rec.home.stations!==5) add("P1","首页关卡数非5",JSON.stringify(rec.home));
  const ids=await ev("window.__mathStation.levels");
  for(let li=0;li<ids.length;li++){
    const id=ids[li];
    await ev(`(()=>{const m=document.querySelector('#modalRoot');if(m)m.innerHTML='';window.__mathStation.renderHome();})()`); await sleep(120);
    if(!await enterLevel(id)) add("P0","进入关卡失败","L"+id);
    const dots=await ev(`document.querySelectorAll('.rounds i').length`);
    const lrec={id,dots,rounds:[],modal:null,again:null};
    if(dots!==3) add("P1","每关圆点数非3","L"+id+" dots="+dots);
    let firstGoal="";
    for(let rr=0;rr<3;rr++){
      const st=await state();
      const readBefore=await readoutText();
      const hit=await ev(`(()=>{const out=[];
        document.querySelectorAll('#stageInner input[type=range]').forEach(e=>{const b=e.getBoundingClientRect();out.push({k:'range',w:+b.width.toFixed(1),h:+b.height.toFixed(1)});});
        document.querySelectorAll('#stageInner svg').forEach(e=>{const b=e.getBoundingClientRect();out.push({k:'svg',w:+b.width.toFixed(1),h:+b.height.toFixed(1)});});
        document.querySelectorAll('#stageInner .pcard').forEach(e=>{const b=e.getBoundingClientRect();out.push({k:'pcard',w:+b.width.toFixed(1),h:+b.height.toFixed(1)});});
        const m=out.reduce((a,x)=>Math.min(a,Math.min(x.w,x.h)),9999);
        return {min:+m.toFixed(1),items:out};})()`);
      const rrec={round:rr+1,entryLocked:st.btnDisabled,entryFeedback:st.feedback,entryRound:st.round,goal:st.goal,readBefore,readAfter:null,changed:null,solved:false,why:false,again:false,overflow:null,hit};
      if(rr===0) firstGoal=st.goal;
      if(st.btnDisabled!==true){ add("P0","进入即达标","L"+id+"R"+(rr+1)); rec.entrySolved++; }
      if(st.feedbackGood||/明白了|答对|正确/.test(st.feedback)) add("P0","进入即已答对","L"+id+"R"+(rr+1));
      if(st.round!==rr) add("P1","轮次未按序","L"+id+"R"+(rr+1)+" round="+st.round);
      if(hit && hit.min<44) add("P1","可拖热区<44","L"+id+"R"+(rr+1)+" min="+hit.min);
      const rkey=keyOf(no,id,rr+1);
      const sol=await solveRound(recipes.rounds[rkey]);
      if(sol.recipe){
        recipes.rounds[rkey]={goal:st.goal,actions:sol.recipe.actions};
        recipesDirty=true;
      }
      rrec.recipe=sol.source==="recipe"?"replay":(sol.recipe?"recorded":sol.source||"none");
      await sleep(380);
      const after=await state();
      rrec.readAfter=await readoutText();
      rrec.changed=rrec.readAfter!==readBefore;
      rrec.solved=sol.ok&&after.btnDisabled===false;
      rrec.feedback=after.feedback; rrec.feedbackGood=after.feedbackGood;
      rrec.why=/这说明什么/.test(after.why); rrec.again=/换个数字再来一次|再玩一次/.test(after.again);
      rrec.overflow=await overflow();
      rrec.layout=await answerLayout();
      if(rrec.layout.residual>1) add("P1","答对后仍有内部滚动","L"+id+"R"+(rr+1)+" residual="+rrec.layout.residual);
      if(rrec.layout.whyCoverRange>4) add("P1","说明面板遮挡滑杆","L"+id+"R"+(rr+1)+" cover="+rrec.layout.whyCoverRange);
      if(rrec.layout.whyCoverFeedback>4) add("P1","说明面板遮挡反馈条","L"+id+"R"+(rr+1)+" cover="+rrec.layout.whyCoverFeedback);
      if(!rrec.solved) add("P0","本轮未解出","L"+id+"R"+(rr+1)+" log="+sol.log.join(","));
      if(rrec.solved){
        rec.roundsOk++;
        if(!rrec.feedbackGood||!/明白了|答对|正确|对了/.test(rrec.feedback)) add("P1","答对反馈异常","L"+id+"R"+(rr+1));
        if(!rrec.why) add("P1","缺这说明什么","L"+id+"R"+(rr+1));
        if(!rrec.again) add("P1","缺换个数字再来一次","L"+id+"R"+(rr+1));
      }
      if(rrec.overflow>1) add("P1","横向溢出","L"+id+"R"+(rr+1)+" px="+rrec.overflow);
      rec.roundsTotal++;
      lrec.rounds.push(rrec);
      if(!rrec.solved) break;
      if(rr<2){
        const advanced=await advanceRound(rr+1);
        if(!advanced) add("P0","点继续未进入下一轮","L"+id+"R"+(rr+1));
      }
    }
    if(lrec.rounds.length===3 && lrec.rounds.every(r=>r.solved)){
      await waitOverlay(); await sleep(400);
      const m=await modalAudit();
      lrec.modal=m;
      if(!m) add("P0","完成弹层未出现","L"+id);
      else{
        if(!m.hasKicker||!m.hasBadge||!m.hasTitle||!m.hasBody||!m.hasTakeaway||!m.hasNext) add("P0","弹层结构缺失","L"+id);
        if(!m.fits) add("P1","弹层超视口","L"+id);
        if(!m.hasWhy) add("P1","弹层缺这说明什么","L"+id);
        if(!m.hasAgain) add("P1","弹层缺再来一次","L"+id);
      }
      if(m){
        const compBefore=await ev(`window.__mathStation?.state?.completed?.size`);
        const okTap=await tapSel('#compAgain');
        await sleep(650);
        const afterAgain=await state();
        const modalGone=!(await ev(`!!document.querySelector('#overlay.show')`));
        const goalChanged=afterAgain.goal!==firstGoal;
        lrec.again={clicked:okTap,modalGone,roundReset:afterAgain.round===0,relocked:afterAgain.btnDisabled===true,
          goalChanged,progressKept:afterAgain.completed>=compBefore,goalBefore:firstGoal,goalAfter:afterAgain.goal};
        if(!okTap) add("P1","再来一次点击无效","L"+id);
        if(!modalGone) add("P1","再来一次后弹层未关","L"+id);
        if(!lrec.again.roundReset) add("P1","再来一次未回到首轮","L"+id);
        if(!lrec.again.relocked) add("P1","再来一次后未重新锁定","L"+id);
        if(!lrec.again.progressKept) add("P0","再来一次抹掉进度","L"+id);
        if(!goalChanged) add("P1","换个数字后目标未变","L"+id+" before="+firstGoal+" after="+afterAgain.goal);
      }
    }
    rec.levels.push(lrec);
    await ev(`(()=>{const m=document.querySelector('#modalRoot');if(m)m.innerHTML='';window.__mathStation.renderHome();})()`); await sleep(180);
  }
  await ev("window.__mathStation.renderHome()"); await sleep(200);
  const beforeReload=await ev(`(()=>({label:(document.querySelector('.progress-label')?.textContent||'').trim(),done:document.querySelectorAll('.station.done').length}))()`);
  await cdp.send("Page.reload",{ignoreCache:true});
  for(let i=0;i<120;i++){ try{ if(await ev("document.readyState")==="complete") break; }catch{} await sleep(80); }
  await sleep(400);
  const afterReload=await ev(`(()=>({label:(document.querySelector('.progress-label')?.textContent||'').trim(),done:document.querySelectorAll('.station.done').length}))()`);
  rec.progress={beforeReload,afterReload};
  if(beforeReload.label!=="已发明 5 / 5"||beforeReload.done!==5) add("P0","完成后进度非5/5",JSON.stringify(beforeReload));
  if(afterReload.label!=="已发明 5 / 5"||afterReload.done!==5) add("P0","刷新后进度丢失",JSON.stringify(afterReload));

  for(const e of cdp.events){
    if(e.method==="Runtime.exceptionThrown") consoleErrors.push(JSON.stringify(e.params).slice(0,240));
    if(e.method==="Runtime.consoleAPICalled"&&e.params.type==="error") consoleErrors.push(JSON.stringify(e.params.args||[]).slice(0,240));
    if(e.method==="Runtime.consoleAPICalled"&&e.params.type==="warning") consoleWarnings.push(JSON.stringify(e.params.args||[]).slice(0,240));
    if(e.method==="Log.entryAdded"){ const t=e.params.entry; if(t.level==="error"&&!/favicon|Manifest/i.test(t.text||"")) consoleErrors.push((t.text||"").slice(0,240)); }
  }
  rec.console={errors:[...new Set(consoleErrors)],warnings:[...new Set(consoleWarnings)]};
  if(rec.console.errors.length) add("P1","console error",rec.console.errors.slice(0,3).join(" ; "));
  const p0=rec.issues.filter(i=>i.sev==="P0").length, p1=rec.issues.filter(i=>i.sev==="P1").length;
  rec.counts={P0:p0,P1:p1};
  rec.result=(p0||p1)?"FAIL":"PASS";
  return rec;
}

async function main(){
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets=await http(`http://127.0.0.1:${PORT}/json`);
  const page=targets.find(x=>x.type==="page");
  cdp=new CDP(page.webSocketDebuggerUrl); await cdp.ready;
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:375,height:667,deviceScaleFactor:2,mobile:true});
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const out=[];
  for(const no of Object.keys(FILES)){
    const rec=await verifyStation(no);
    out.push(rec);
    console.log(`${no}: ${rec.result} rounds ${rec.roundsOk}/${rec.roundsTotal} entrySolved=${rec.entrySolved} P0=${rec.counts.P0} P1=${rec.counts.P1} progress=${rec.progress.beforeReload.label} -> ${rec.progress.afterReload.label}`);
  }
  fs.writeFileSync(path.join(OUTROOT,"verify-26-29.json"),JSON.stringify({testedAt:new Date().toISOString(),viewport:"375x667@2",stations:out},null,2));
  if(recipesDirty){
    const sorted={};
    for(const k of Object.keys(recipes.rounds).sort()) sorted[k]=recipes.rounds[k];
    recipes.rounds=sorted;
    recipes.updatedAt=new Date().toISOString();
    fs.writeFileSync(RECIPES_FILE,JSON.stringify(recipes,null,2)+"\n");
    console.log("配方已写入",path.relative(ROOT,RECIPES_FILE),Object.keys(recipes.rounds).length,"条");
  }
  const totalRounds=out.reduce((a,r)=>a+r.roundsTotal,0);
  const okRounds=out.reduce((a,r)=>a+r.roundsOk,0);
  const replayed=out.reduce((a,r)=>a+r.levels.reduce((x,l)=>x+l.rounds.filter(t=>t.recipe==="replay").length,0),0);
  const fails=out.reduce((a,r)=>a+r.counts.P0+r.counts.P1,0);
  console.log("OVERALL",fails?"FAIL":"PASS","rounds",okRounds+"/"+totalRounds,"配方回放",replayed+"/"+totalRounds,"P0+P1",fails);
  cdp.ws.close(); chrome.kill("SIGKILL"); process.exit(fails?1:0);
}
main().catch(e=>{ console.error("FATAL",e.message,e.stack); try{chrome.kill("SIGKILL");}catch{} process.exit(2); });
