import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';
import { DEFAULT_SETTINGS } from '../src/shared/types';
const built = await build({entryPoints:['src/plugin/controller.ts'],bundle:true,write:false,format:'iife',target:'es2020'});
const code=built.outputFiles[0].text;
function harness() {
  const messages:any[]=[];
  const listeners:Record<string,()=>void>={};
  const data:Record<string,string>={};
  const page:any={id:'0:1',name:'交付页面',type:'PAGE',parent:{type:'DOCUMENT'},children:[],selection:[],getPluginData:(k:string)=>data[k]||'',setPluginData:(k:string,v:string)=>{data[k]=v;},on:(name:string,cb:()=>void)=>listeners[name]=cb,off:(name:string)=>delete listeners[name]};
  const black={type:'SOLID',color:{r:17/255,g:17/255,b:17/255},opacity:1};
  const child:any={id:'1:2',name:'未绑定颜色',type:'RECTANGLE',parent:null,visible:true,locked:false,fills:[black],strokes:[],fillStyleId:'',strokeStyleId:'',removed:false};
  const root:any={id:'1:1',name:'交付画板',type:'FRAME',parent:page,visible:true,locked:false,children:[child],fills:[],strokes:[],fillStyleId:'',strokeStyleId:'',removed:false};
  child.parent=root;page.children=[root];page.selection=[root,child];
  const nodes:any={'1:1':root,'1:2':child,'0:1':page};
  const api:any={currentPage:page,ui:{postMessage:(m:any)=>messages.push(m)},showUI:()=>{},on:(name:string,cb:()=>void)=>listeners[name]=cb,variables:{getVariableByIdAsync:async()=>null},clientStorage:{getAsync:async()=>DEFAULT_SETTINGS,setAsync:async()=>{}},getNodeByIdAsync:async(id:string)=>nodes[id]||null,viewport:{scrollAndZoomIntoView:()=>{}},notify:()=>{},commitUndo:()=>{}};
  vm.runInNewContext(code,{figma:api,__html__:'',setTimeout,clearTimeout,console});
  const send=async(m:any)=>{await api.ui.onmessage(m);};
  return {messages,listeners,page,root,child,nodes,send,api,data};
}
function setModuleCorners(node: SceneNode) {
  Object.assign(node,{name:'模块 / 商品',width:200,height:220,topLeftRadius:10,topRightRadius:12,bottomLeftRadius:12,bottomRightRadius:12,setBoundVariable:()=>{}});
}
test('旧设置保留标尺与过滤，布局关闭后可显式开启并复查原范围',async()=>{
  const h=harness();
  h.api.clientStorage.getAsync=async(key:string)=>key==='zhuan-design-lint-settings-v3'
    ? {text:false,fill:false,stroke:false,radius:false,scale:0.5,dpScale:2,live:false,includeLocked:true,layout:true,autoLayout:true}
    : undefined;
  const savedKeys:string[]=[];
  h.api.clientStorage.setAsync=async(key:string)=>{savedKeys.push(key);};
  await h.send({type:'ready'});
  const settings=h.messages.find(m=>m.type==='init').settings;
  assert.equal(settings.layout,false);assert.equal(settings.autoLayout,false);assert.equal(settings.dpScale,2);assert.equal(settings.scale,0.5);
  assert.equal(settings.fill,false);assert.equal(settings.live,false);assert.equal(settings.includeLocked,true);
  Object.assign(h.child,{width:48,height:48,reactions:[{trigger:{type:'ON_CLICK'},actions:[{type:'URL',url:'https://example.com'}]}]});
  await h.send({type:'scan',scope:'selection'});
  assert.equal(h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.length,0);
  await h.send({type:'settings',settings:{...settings,layout:true}});
  assert.ok(savedKeys.includes('zhuan-design-lint-settings-v4'));
  const result=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  assert.equal(result.issues[0].rule,'touch-target-too-small');assert.equal(result.scope,'selection');assert.equal(result.scanned,2);
  assert.ok(result.notices.some((s:string)=>s.includes('1dp = 2')));
});
test('布局问题预览仅给人工说明，一键修复不修改触控尺寸',async()=>{
  const h=harness();h.child.fillStyleId='S:color';
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[]});
  Object.assign(h.child,{width:40,height:40,reactions:[{trigger:{type:'ON_CLICK'},actions:[{type:'URL',url:'https://example.com'}]}]});
  await h.send({type:'ready'});await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,layout:true}});await h.send({type:'scan',scope:'page'});
  const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues[0];
  assert.equal(issue.rule,'touch-target-too-small');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'layout'});
  const plan=h.messages.find(m=>m.type==='repair-plan').plan;
  assert.equal(plan.items[0].options.length,0);assert.match(plan.items[0].note,/人工确认/);
  await h.send({type:'auto-repair',scope:'page'});
  assert.equal(h.child.width,40);assert.equal(h.child.height,40);
  assert.equal(h.messages.find(m=>m.type==='repair-complete').log.entries.length,0);
});
test('扫描重叠选择不重复，定位不改变复查范围，忽略可恢复',async()=>{
  const h=harness();await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  let r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  assert.equal(r.scanned,2);assert.equal(r.issues.length,1);
  await h.send({type:'locate',nodeIds:['1:2']});assert.equal(h.page.selection[0],h.child);
  await h.send({type:'ignore',fingerprint:r.issues[0].fingerprint,reason:'活动插画'});
  r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.issues.length,0);assert.equal(r.ignored.length,1);
  await h.send({type:'settings',settings:DEFAULT_SETTINGS});
  r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.scanned,2);assert.equal(r.ignored.length,1);
  await h.send({type:'restore',fingerprint:r.ignored[0].fingerprint});
  r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.issues.length,1);assert.equal(r.ignored.length,0);
});
test('隐藏和锁定祖先按设置跳过',async()=>{
  const h=harness();h.root.locked=true;await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});
  let r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.scanned,0);assert.equal(r.issues.length,0);
  await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,includeLocked:true}});
  r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.scanned,2);assert.equal(r.issues.length,1);
});
test('空页面扫描返回完整空结果；空选择提示选择范围',async()=>{
  const h=harness();h.page.children=[];h.page.selection=[];await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});
  assert.equal(h.messages.filter(m=>m.type==='result').slice(-1)[0].result.scanned,0);
  await h.send({type:'scan',scope:'selection'});assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('请先')));
});
test('删除后定位返回错误，读取失败不能呈现为完整通过',async()=>{
  const h=harness();await h.send({type:'ready'});delete h.nodes['1:2'];await h.send({type:'locate',nodeIds:['1:2']});
  assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('删除')));
  Object.defineProperty(h.child,'fills',{get:()=>{throw new Error('unreadable');}});
  await h.send({type:'scan',scope:'page'});const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  assert.equal(r.unreadable,1);assert.equal(r.complete,false);
});
test('页面 nodechange 自动复查，并保持初始范围',async()=>{
  const h=harness();await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  h.page.selection=[h.child];h.child.fillStyleId='S:color';h.listeners.nodechange();
  await new Promise(resolve=>setTimeout(resolve,680));
  const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  assert.equal(r.scanned,2);assert.equal(r.issues.length,0);
});
test('批量修复预览后修改属性、复查与导出修复记录',async()=>{
  const h=harness();setModuleCorners(h.child);
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});
  const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;const issue=r.issues.find((i:any)=>i.rule==='radius-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'test'});
  const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;assert.equal(h.child.topLeftRadius,10);
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'}]});
  assert.equal(h.child.topLeftRadius,12);assert.equal(h.child.topRightRadius,12);
  const updated=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  assert.equal(updated.issues.filter((i:any)=>i.category==='radius').length,0);assert.equal(updated.repairHistory[0].entries[0].status,'applied');
});
test('预览后图层改变则跳过，失败项恢复并记录',async()=>{
  const h=harness();setModuleCorners(h.child);
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});
  let r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;let issue=r.issues.find((i:any)=>i.rule==='radius-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'test'});let plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  h.child.name='模块 / 预览后改名';await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'}]});assert.equal(h.child.topLeftRadius,10);
  let log=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0].log;assert.equal(log.entries[0].status,'skipped');
  r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;issue=r.issues.find((i:any)=>i.rule==='radius-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'test2'});plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  let value=10;Object.defineProperty(h.child,'topLeftRadius',{get:()=>value,set:(v:number)=>{value=v;if(v===12)throw new Error('write failed');}});
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'}]});assert.equal(h.child.topLeftRadius,10);
  log=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0].log;assert.equal(log.entries[0].status,'failed');assert.ok(log.entries[0].message.includes('已恢复'));
});
test('修复同一属性多个目标会被拒绝，关闭规则导致预览失效',async()=>{
  const h=harness();setModuleCorners(h.child);
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});
  const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;const issue=r.issues.find((i:any)=>i.rule==='radius-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'test'});const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'},{issueId:issue.id,optionId:'radius:12'}]});
  assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('多个修复目标')));assert.equal(h.child.topLeftRadius,10);
  await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,radius:false}});
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'}]});
  assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('过期')));
});
test('一键修复建立唯一同值颜色样式，圆角仍由设计师确认',async()=>{
  const h=harness();const style:any={id:'S:black',name:'黑色',paints:h.child.fills,type:'PAINT'};
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[style],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>style,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});
  h.api.variables.getLocalVariablesAsync=async()=>[];
  h.child.setFillStyleIdAsync=async(id:string)=>{h.child.fillStyleId=id;};
  setModuleCorners(h.child);
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});await h.send({type:'auto-repair'});
  assert.equal(h.child.fillStyleId,'S:black');assert.equal(h.child.topLeftRadius,10);
  const done=h.messages.find(m=>m.type==='repair-complete');assert.equal(done.automatic,true);assert.equal(done.log.entries[0].status,'applied');
  const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.deepEqual(Array.from(r.issues,(i:any)=>i.rule),['radius-outside-spec']);
});
test('清理仅删除勾选项，预览后出现内容的空文字会跳过',async()=>{
  const h=harness();h.api.root={children:[h.page]};h.api.loadAllPagesAsync=async()=>{};h.page.flowStartingPoints=[];
  const add=(id:string):any=>{const n:any={...h.child,id,type:'TEXT',characters:'',fills:[],getStyledTextSegments:()=>[],parent:h.root};n.remove=()=>{n.removed=true;h.root.children=h.root.children.filter((c:any)=>c!==n);};h.nodes[id]=n;h.root.children.push(n);return n;};
  const a=add('empty-a'),b=add('empty-b');await h.send({type:'ready'});
  await h.send({type:'cleanup-preview',scope:'page'});let plan=h.messages.filter(m=>m.type==='cleanup-plan').slice(-1)[0].plan;
  await h.send({type:'cleanup-apply',planId:plan.id,nodeIds:[a.id]});assert.equal(a.removed,true);assert.equal(b.removed,false);
  await h.send({type:'cleanup-preview',scope:'page'});plan=h.messages.filter(m=>m.type==='cleanup-plan').slice(-1)[0].plan;b.characters='刚添加的内容';
  await h.send({type:'cleanup-apply',planId:plan.id,nodeIds:[b.id]});assert.equal(b.removed,false);assert.equal(h.messages.filter(m=>m.type==='cleanup-complete').slice(-1)[0].entries[0].status,'skipped');
});
test('清理页面引用加载失败会释放操作状态，后续重试仍可预览',async()=>{
  const h=harness();h.api.root={children:[h.page]};h.api.loadAllPagesAsync=async()=>{throw new Error('离线，页面无法加载');};
  await h.send({type:'ready'});await h.send({type:'cleanup-preview',scope:'page'});assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('离线')));
  h.api.loadAllPagesAsync=async()=>{};h.page.flowStartingPoints=[];await h.send({type:'cleanup-preview',scope:'page'});assert.ok(h.messages.some(m=>m.type==='cleanup-plan'));
});
test('整组忽略和恢复保留每项原因及原始指纹',async()=>{
  const h=harness();const other={...h.child,id:'other',parent:h.root};h.root.children.push(other);h.nodes.other=other;
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
  await h.send({type:'ignore-group',fingerprints:r.issues.map((i:any)=>i.fingerprint),reason:'已确认业务色'});let after=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(after.issues.length,0);assert.equal(after.ignored.length,2);assert.ok(after.ignored.every((i:any)=>i.ignore.reason==='已确认业务色'));
  await h.send({type:'restore-group',fingerprints:after.ignored.map((i:any)=>i.fingerprint)});after=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(after.issues.length,2);
});
test('无需先扫描，一次点击连续修复超过 100 项，统一反馈关联数与剩余原因',async()=>{
  const h=harness();const style:any={id:'S:black',name:'黑色',paints:h.child.fills,type:'PAINT'};
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[style],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>style,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});
  h.api.variables.getLocalVariablesAsync=async()=>[];
  h.root.children=[];
  for(let i=0;i<105;i++) {
    const n={...h.child,id:'node-'+i,parent:h.root};n.setFillStyleIdAsync=async(id:string)=>{n.fillStyleId=id;};h.nodes[n.id]=n;h.root.children.push(n);
  }
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  assert.ok(h.root.children.every((n:any)=>n.fillStyleId===style.id));
  const complete=h.messages.filter(m=>m.type==='repair-complete');assert.equal(complete.length,1);assert.equal(complete[0].log.entries.length,105);assert.equal(complete[0].remaining,0);assert.ok(complete[0].log.entries.every((e:any)=>e.association==='local'));
});
test('没有唯一目标时也发送持久完成结果和未处理原因',async()=>{
  const h=harness();Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});h.api.variables.getLocalVariablesAsync=async()=>[];
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  const done=h.messages.find(m=>m.type==='repair-complete');assert.equal(done.log.entries.length,0);assert.equal(done.remaining,1);assert.equal(done.blockers[0].count,1);
});
test('按团队实际值去重并优先语义色，关联后给出真实团队颜色计数',async()=>{
  const h=harness();let key='';const value={...h.child.fills[0].color,a:1};
  const definitions=[{name:'中性色/强',key:'primitive',resolvedType:'COLOR'},{name:'文字/一级',key:'semantic',resolvedType:'COLOR'}];
  const vars=definitions.map(d=>({...d,id:d.key,resolveForConsumer:()=>({value})}));
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Colors',libraryName:'zhuanzhuan Design',key:'colors'}],getVariablesInLibraryCollectionAsync:async()=>definitions}});
  Object.assign(h.api.variables,{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async(k:string)=>vars.find(v=>v.key===k),getVariableByIdAsync:async(id:string)=>vars.find(v=>v.id===id),getVariableCollectionByIdAsync:async()=>null,setBoundVariableForPaint:(p:any,_field:string,v:any)=>{key=v.key;return {...p,boundVariables:{color:{type:'VARIABLE_ALIAS',id:v.id}}};}});
  h.child.setFillStyleIdAsync=async()=>{};
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  assert.equal(key,'semantic');const done=h.messages.find(m=>m.type==='repair-complete');assert.equal(done.log.entries[0].association,'teamColor');assert.equal(done.log.entries[0].status,'applied');
});
test('一键修复遵守刚切换的页面范围，并让库不可读取的原因可见',async()=>{
  const h=harness();h.page.selection=[h.child];
  const other={...h.child,id:'outside',parent:h.page};h.nodes.outside=other;h.page.children.push(other);
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>{throw new Error('offline');}}});h.api.variables.getLocalVariablesAsync=async()=>[];
  await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});await h.send({type:'auto-repair',scope:'page'});
  const r=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(r.scope,'page');assert.equal(r.scanned,3);
  const done=h.messages.find(m=>m.type==='repair-complete');assert.ok(done.blockers.some((b:any)=>b.reason.includes('连接与库权限')));
});

test('完整修复摘要包含超过100项而不是首批上限，反馈显示实际撤销批数',async()=>{
  const h=harness();const style:any={id:'S:summary',name:'黑色',type:'PAINT',paints:h.child.fills};
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[style],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>style,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});
  h.api.variables.getLocalVariablesAsync=async()=>[];h.root.children=[];h.page.selection=[h.root];
  for(let i=0;i<121;i++){const n:any={...h.child,id:'summary-'+i,parent:h.root};n.setFillStyleIdAsync=async(id:string)=>{n.fillStyleId=id;};h.nodes[n.id]=n;h.root.children.push(n);}
  await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  const summary=h.messages.filter(m=>m.type==='repair-summary').slice(-1)[0];
  assert.equal(summary.automatic,121);assert.equal(summary.automaticIssueIds.length,121);assert.equal(summary.manual,0);assert.equal(summary.review,0);
  await h.send({type:'auto-repair'});const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];
  assert.equal(done.log.entries.filter((e:any)=>e.status==='applied').length,121);assert.equal(done.undoBatches,2);assert.equal(done.verified,true);assert.equal(done.remaining,0);
});

test('控制器读回拒绝无作用setter，不计已修复并恢复当前属性',async()=>{
  const h=harness();const before=h.child.fills;const style:any={id:'S:no-op',name:'黑色',type:'PAINT',paints:before};let writes=0;
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[style],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>style,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});
  h.api.variables.getLocalVariablesAsync=async()=>[];h.child.setFillStyleIdAsync=async()=>{writes++;};
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];
  assert.equal(done.log.entries.length,1);assert.equal(done.log.entries[0].status,'failed');assert.match(done.log.entries[0].message,/未关联目标值/);assert.match(done.log.entries[0].message,/已恢复/);
  assert.equal(h.child.fillStyleId,'');assert.equal(JSON.stringify(h.child.fills),JSON.stringify(before));assert.equal(writes,1);assert.equal(done.remaining,1);
});

test('中性色旧值只提醒，C1 真实同值变量可以直接关联',async()=>{
  const h=harness();
  const oldColor={r:18/255,g:18/255,b:18/255};
  const c1Color={r:15/255,g:17/255,b:21/255};
  const collection:any={id:'C:real',key:'team-collection',name:'Colors',remote:true};
  const variables=[{id:'V:legacy',key:'legacy-primary-text',name:'文字/一级',color:{r:17/255,g:17/255,b:17/255}},{id:'V:c1',key:'c1-primary-text',name:'文字/C1',color:c1Color}].map(({color,...identity})=>({
    ...identity,variableCollectionId:collection.id,resolvedType:'COLOR',remote:true,resolveForConsumer:()=>({value:{...color,a:1}}),
  }));
  Object.assign(h.api,{root:{name:'设计稿',children:[h.page]},getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],loadFontAsync:async()=>{},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Colors',libraryName:'zhuanzhuan Design',key:collection.key}],getVariablesInLibraryCollectionAsync:async()=>variables.map(({key,name,resolvedType})=>({key,name,resolvedType}))}});
  Object.assign(h.api.variables,{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async(key:string)=>variables.find(variable=>variable.key===key)??null,getVariableByIdAsync:async(id:string)=>variables.find(variable=>variable.id===id)??null,getVariableCollectionByIdAsync:async()=>collection,setBoundVariableForPaint:(p:any,_f:string,v:any)=>({...p,boundVariables:{color:{type:'VARIABLE_ALIAS',id:v.id}}})});
  Object.assign(h.child,{type:'TEXT',characters:'正文',fills:[{type:'SOLID',color:oldColor,opacity:1}],textStyleId:'S:body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:22,lineHeight:{unit:'PIXELS',value:32},
    getStyledTextSegments:()=>[{start:0,end:2,characters:'正文',textStyleId:'S:body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:22,lineHeight:{unit:'PIXELS',value:32},fills:h.child.fills,fillStyleId:h.child.fillStyleId}],
    getRangeFills:()=>h.child.fills,setRangeFills:(_start:number,_end:number,paints:any)=>{h.child.fills=paints;},getRangeFillStyleId:()=>h.child.fillStyleId,setRangeFillStyleIdAsync:async(_start:number,_end:number,id:string)=>{h.child.fillStyleId=id;}});
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  const before=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];
  assert.equal(before.log.entries.length,0);
  assert.deepEqual(h.child.fills[0].color,oldColor);
  const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.find((i:any)=>i.rule==='text-neutral-color-outside-spec');
  assert.ok(issue.suggestions.some((suggestion:string)=>suggestion.includes('#0F1115')));
  h.child.fills=[{type:'SOLID',color:c1Color,opacity:1}];
  await h.send({type:'auto-repair',scope:'page'});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];
  assert.equal(done.log.entries.filter((e:any)=>e.status==='applied').length,1);assert.equal(done.log.entries[0].association,'teamColor');assert.equal(h.child.fills[0].boundVariables.color.id,'V:c1');
  assert.deepEqual({...h.child.fills[0].color},c1Color);assert.equal(done.remaining,0);assert.equal(done.verified,true);
  const result=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;assert.equal(result.issues.length,0);
});

test('字号由设计师选择，复查后可一键修复对应行高',async()=>{
  const h=harness();
  const segment={start:0,end:2,characters:'正文',textStyleId:'S:body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:24,lineHeight:{unit:'PIXELS',value:32},fills:[],fillStyleId:'',boundVariables:{}};
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],loadFontAsync:async()=>{},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});
  Object.assign(h.child,{type:'TEXT',characters:segment.characters,fills:[],getStyledTextSegments:()=>[{...segment}],setRangeBoundVariable:()=>{},
    setRangeFontSize:(_start:number,_end:number,size:number)=>{segment.fontSize=size;},
    setRangeLineHeight:(_start:number,_end:number,lineHeight:typeof segment.lineHeight)=>{segment.lineHeight=lineHeight;}});
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  assert.equal(segment.fontSize,24);assert.equal(segment.lineHeight.value,32);
  assert.equal(h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0].log.entries.length,0);
  const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.find((i:any)=>i.rule==='font-size-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'choose-text-size'});
  const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  assert.ok(plan.items[0].options.every((option:any)=>!option.automatic));
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'size:26'}]});
  assert.equal(segment.fontSize,26);assert.equal(segment.lineHeight.value,32);
  await h.send({type:'auto-repair',scope:'page'});
  assert.equal(segment.fontSize,26);assert.equal(segment.lineHeight.value,36);
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];
  assert.deepEqual(Array.from(done.log.entries,(entry:any)=>entry.status),['applied']);
  assert.equal(done.remaining,0);assert.equal(done.verified,true);
});

test('定位后清理沿用已检查的原选择范围，不误删范围外隐藏图层',async()=>{
  const h=harness();h.api.root={name:'设计稿',children:[h.page]};h.api.loadAllPagesAsync=async()=>{};h.page.flowStartingPoints=[];h.page.selection=[h.root];
  const add=(id:string,parent:any):any=>{const n:any={...h.child,id,name:id,visible:false,parent,fills:[]};n.remove=()=>{n.removed=true;parent.children=parent.children.filter((c:any)=>c!==n);};h.nodes[id]=n;parent.children.push(n);return n;};
  const inside=add('原范围隐藏',h.root),outside=add('外部隐藏',h.page);
  await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  await h.send({type:'locate',nodeIds:[outside.id]});assert.equal(h.page.selection[0],outside);
  await h.send({type:'cleanup-preview',scope:'selection'});const plan=h.messages.filter(m=>m.type==='cleanup-plan').slice(-1)[0].plan;
  assert.equal(plan.items.length,1);assert.equal(plan.items[0].id,inside.id);
  await h.send({type:'cleanup-apply',planId:plan.id,nodeIds:plan.items.map((i:any)=>i.id)});
  assert.equal(inside.removed,true);assert.equal(outside.removed,false);
});

test('布局间距自动规整遵守布局开关，关闭后不改变当前奇数值',async()=>{
  const h=harness();h.child.fillStyleId='S:color';
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>null,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});h.api.variables.getLocalVariablesAsync=async()=>[];
  Object.assign(h.root,{layoutMode:'VERTICAL',paddingTop:0,paddingRight:0,paddingBottom:0,paddingLeft:0,itemSpacing:30,primaryAxisAlignItems:'MIN',layoutWrap:'NO_WRAP',counterAxisAlignContent:'AUTO',setBoundVariable:()=>{}});
  const sibling={...h.child,id:'spacing-child',parent:h.root};h.nodes[sibling.id]=sibling;h.root.children.push(sibling);
  await h.send({type:'ready'});await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,layout:true}});await h.send({type:'auto-repair',scope:'selection'});assert.equal(h.root.itemSpacing,32);
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.equal(done.log.entries.filter((e:any)=>e.status==='applied').length,1);
  await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,layout:false}});h.root.itemSpacing=29;
  await h.send({type:'auto-repair'});assert.equal(h.root.itemSpacing,29);
  const next=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.equal(next.log.entries.length,0);assert.equal(next.remaining,0);
});

test('团队库重试与源库同步均完成反馈并释放控制器状态',async()=>{
  const h=harness();h.api.root={name:'zhuanzhuan Design',children:[h.page]};h.page.findAll=()=>[h.root,h.child];h.page.findAllWithCriteria=()=>[];
  const style:any={id:'S:published-text',key:'published-text',name:'正文/24',type:'TEXT',remote:false,fontName:{family:'PingFang SC',style:'Regular'},fontSize:24,lineHeight:{unit:'AUTO'},letterSpacing:{unit:'PIXELS',value:0},textCase:'ORIGINAL',textDecoration:'NONE',paragraphIndent:0,paragraphSpacing:0,getPublishStatusAsync:async()=>'CURRENT'};
  let offline=true;
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[style],importStyleByKeyAsync:async()=>({...style,remote:true}),teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>{if(offline)throw new Error('offline');return [];}}});h.api.variables.getLocalVariablesAsync=async()=>[];
  await h.send({type:'ready'});assert.equal(h.messages.filter(m=>m.type==='library-status').slice(-1)[0].color.state,'error');
  offline=false;await h.send({type:'retry-library'});assert.equal(h.messages.filter(m=>m.type==='library-status').slice(-1)[0].color.state,'disabled');assert.equal(h.messages.filter(m=>m.type==='library-retry-complete').length,1);
  await h.send({type:'sync-text-library'});const synced=h.messages.filter(m=>m.type==='text-library-synced').slice(-1)[0];assert.equal(synced.added,1);assert.equal(synced.count,1);
  const status=h.messages.filter(m=>m.type==='library-status').slice(-1)[0];assert.equal(status.text.state,'connected');assert.equal(status.text.count,1);assert.equal(status.text.sources[0],'zhuanzhuan Design');
  await h.send({type:'scan',scope:'page'});assert.ok(h.messages.some(m=>m.type==='repair-summary'));assert.ok(!h.messages.some(m=>m.type==='error'&&m.message.includes('正在修复')));
});

test('检查根或已预览图层移到其他页后不得跨页扫描或执行修复',async()=>{
  const h=harness();h.page.selection=[h.root];setModuleCorners(h.child);h.child.fillStyleId='S:color';
  await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues[0];
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'moved-page'});const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  const elsewhere:any={id:'p:elsewhere',name:'其他页面',type:'PAGE',children:[h.child],parent:{type:'DOCUMENT'}};h.child.parent=elsewhere;h.root.children=[];
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:'radius:12'}]});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.equal(done.log.entries[0].status,'skipped');assert.match(done.log.entries[0].message,/移出检查页面/);assert.equal(h.child.topLeftRadius,10);
  h.root.parent=elsewhere;h.page.children=[];h.page.selection=[h.root];
  const results=h.messages.filter(m=>m.type==='result').length;await h.send({type:'scan',scope:'selection'});
  assert.equal(h.messages.filter(m=>m.type==='result').length,results);assert.ok(h.messages.some(m=>m.type==='error'&&m.message.includes('检查范围已被删除')));
});

test('关闭布局或规范核对后卡片不进入摘要及自动修复，即使卡片开关保留开启',async()=>{
  const h=harness();h.child.fillStyleId='S:color';
  Object.assign(h.api,{getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],getStyleByIdAsync:async()=>null,teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}});h.api.variables.getLocalVariablesAsync=async()=>[];
  Object.assign(h.root,{name:'商品卡片',layoutMode:'NONE',width:320,height:100});
  Object.assign(h.child,{x:16,y:16,width:280,height:24,layoutPositioning:'AUTO',resizeWithoutConstraints:()=>{}});
  await h.send({type:'ready'});await h.send({type:'scan',scope:'selection'});
  assert.ok(!h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.some((i:any)=>i.rule==='card-auto-layout'));
  await h.send({type:'settings',settings:{...DEFAULT_SETTINGS,layout:true,autoLayout:true}});
  assert.ok(h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.some((i:any)=>i.rule==='card-auto-layout'));
  for(const settings of [{...DEFAULT_SETTINGS,layout:false,autoLayout:true},{...DEFAULT_SETTINGS,layout:true,checkSpec:false,autoLayout:true}]) {
    await h.send({type:'settings',settings});const result=h.messages.filter(m=>m.type==='result').slice(-1)[0].result;
    assert.equal(result.issues.filter((i:any)=>i.rule==='card-auto-layout').length,0);assert.equal(h.messages.filter(m=>m.type==='repair-summary').slice(-1)[0].automatic,0);
    await h.send({type:'auto-repair'});assert.equal(h.root.layoutMode,'NONE');assert.equal(h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0].log.entries.length,0);
  }
});

test('近似文字改色准备时原绑定库读取短暂失败，不能误判为图层变化而跳过',async()=>{
  const h=harness();const oldValue={r:254/255,g:16/255,b:40/255,a:1},value={r:1,g:15/255,b:39/255,a:1};
  const sourceCollection:any={id:'C:other',key:'other-collection',name:'Other colors',remote:true};
  const collection:any={id:'C:team',key:'team-collection',name:'Colors',remote:true};
  const source:any={id:'V:source',key:'source-color',name:'原颜色',resolvedType:'COLOR',variableCollectionId:sourceCollection.id,remote:true,resolveForConsumer:()=>({value:oldValue})};
  const target:any={id:'V:team',key:'target-color',name:'品牌/主色',resolvedType:'COLOR',variableCollectionId:collection.id,remote:true,resolveForConsumer:()=>({value})};
  let sourceReadable=true,loads=0;
  Object.assign(h.api,{root:{name:'设计稿',children:[h.page]},getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],loadFontAsync:async()=>{loads++;sourceReadable=false;},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Colors',libraryName:'zhuanzhuan Design',key:collection.key}],getVariablesInLibraryCollectionAsync:async()=>[{key:target.key,name:target.name,resolvedType:'COLOR'}]}});
  Object.assign(h.api.variables,{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async()=>target,getVariableByIdAsync:async(id:string)=>id===source.id?sourceReadable?source:null:id===target.id?target:null,getVariableCollectionByIdAsync:async(id:string)=>id===sourceCollection.id?sourceCollection:collection,setBoundVariableForPaint:(p:any,_f:string,v:any)=>({...p,boundVariables:{color:{type:'VARIABLE_ALIAS',id:v.id}}})});
  Object.assign(h.child,{type:'TEXT',characters:'正文',fills:[{type:'SOLID',color:{r:oldValue.r,g:oldValue.g,b:oldValue.b},opacity:1,boundVariables:{color:{type:'VARIABLE_ALIAS',id:source.id}}}],textStyleId:'S:body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:22,lineHeight:{unit:'PIXELS',value:32},
    getStyledTextSegments:()=>[{start:0,end:2,characters:'正文',textStyleId:'S:body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:22,lineHeight:{unit:'PIXELS',value:32},fills:h.child.fills,fillStyleId:h.child.fillStyleId}],
    getRangeFills:()=>h.child.fills,setRangeFills:(_s:number,_e:number,p:any)=>{h.child.fills=p;},getRangeFillStyleId:()=>h.child.fillStyleId,setRangeFillStyleIdAsync:async(_s:number,_e:number,id:string)=>{h.child.fillStyleId=id;}});
  await h.send({type:'ready'});await h.send({type:'auto-repair',scope:'page'});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.ok(loads>0);
  assert.equal(done.log.entries[0].status,'applied',JSON.stringify(done.log.entries));assert.equal(done.log.entries[0].association,'teamColor');assert.equal(h.child.fills[0].boundVariables.color.id,target.id);assert.equal(h.child.fills[0].color.r,1);assert.equal(done.remaining,0);
  assert.equal(sourceReadable,false);
});

test('近似颜色候选导入刷新集合名称，仅库元数据改变不得让修复预览失效',async()=>{
  const h=harness();const oldValue={r:18/255,g:18/255,b:18/255,a:1},value={r:17/255,g:17/255,b:17/255,a:1};
  const sourceCollection:any={id:'C:other',key:'other-collection',name:'Other colors',remote:true};
  const collection:any={id:'C:team',key:'team-collection',name:'Colors',remote:true};
  const source:any={id:'V:source',key:'source-color',name:'原颜色',resolvedType:'COLOR',variableCollectionId:sourceCollection.id,remote:true,resolveForConsumer:()=>({value:oldValue})};
  const target:any={id:'V:team',key:'target-color',name:'文字/一级',resolvedType:'COLOR',variableCollectionId:collection.id,remote:true,resolveForConsumer:()=>({value})};
  let refreshCollection=false;
  Object.assign(h.api,{root:{name:'设计稿',children:[h.page]},getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Colors',libraryName:'zhuanzhuan Design',key:collection.key}],getVariablesInLibraryCollectionAsync:async()=>[{key:target.key,name:target.name,resolvedType:'COLOR'}]}});
  Object.assign(h.api.variables,{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async()=>{if(refreshCollection)sourceCollection.name='其他库新版名称';return target;},getVariableByIdAsync:async(id:string)=>id===source.id?source:id===target.id?target:null,getVariableCollectionByIdAsync:async(id:string)=>id===sourceCollection.id?sourceCollection:collection,setBoundVariableForPaint:(p:any,_f:string,v:any)=>({...p,boundVariables:{color:{type:'VARIABLE_ALIAS',id:v.id}}})});
  h.child.fills=[{type:'SOLID',color:{r:oldValue.r,g:oldValue.g,b:oldValue.b},opacity:1,boundVariables:{color:{type:'VARIABLE_ALIAS',id:source.id}}}];h.child.setFillStyleIdAsync=async(id:string)=>{h.child.fillStyleId=id;};
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.find((i:any)=>i.rule==='color-outside-spec');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'collection-refresh'});const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;
  const option=plan.items[0].options.find((o:any)=>o.action.kind==='candidate');assert.ok(option);refreshCollection=true;
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:option.id}]});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.equal(done.log.entries[0].status,'applied',JSON.stringify(done.log.entries));assert.equal(h.child.fills[0].boundVariables.color.id,target.id);assert.equal(h.child.fills[0].color.r,17/255);assert.equal(done.remaining,0);
});

test('导入团队变量新增默认解析模式不算图层变化，显式选择模式仍由守卫核对',async()=>{
  const h=harness();const value={r:17/255,g:17/255,b:17/255,a:1};
  const collection:any={id:'C:team',key:'team-collection',name:'Colors',remote:true};
  const variable:any={id:'V:team',key:'target-color',name:'文字/一级',resolvedType:'COLOR',variableCollectionId:collection.id,remote:true,resolveForConsumer:()=>({value})};
  Object.assign(h.api,{root:{name:'设计稿',children:[h.page]},getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Colors',libraryName:'zhuanzhuan Design',key:collection.key}],getVariablesInLibraryCollectionAsync:async()=>[{key:variable.key,name:variable.name,resolvedType:'COLOR'}]}});
  let addMode=false;Object.assign(h.api.variables,{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async()=>{if(addMode)h.child.resolvedVariableModes={[collection.id]:'default-mode'};return variable;},getVariableByIdAsync:async(id:string)=>id===variable.id?variable:null,getVariableCollectionByIdAsync:async()=>collection,setBoundVariableForPaint:(p:any,_f:string,v:any)=>({...p,boundVariables:{color:{type:'VARIABLE_ALIAS',id:v.id}}})});
  h.child.explicitVariableModes={};h.child.resolvedVariableModes={};h.child.fills=[{type:'SOLID',color:{r:18/255,g:18/255,b:18/255},opacity:1}];h.child.setFillStyleIdAsync=async(id:string)=>{h.child.fillStyleId=id;};
  await h.send({type:'ready'});await h.send({type:'scan',scope:'page'});const issue=h.messages.filter(m=>m.type==='result').slice(-1)[0].result.issues.find((i:any)=>i.rule==='missing-color-binding');
  await h.send({type:'repair-preview',issueIds:[issue.id],requestId:'default-mode'});const plan=h.messages.filter(m=>m.type==='repair-plan').slice(-1)[0].plan;const option=plan.items[0].options.find((o:any)=>o.action.kind==='candidate');addMode=true;
  await h.send({type:'repair-apply',planId:plan.id,choices:[{issueId:issue.id,optionId:option.id}]});
  const done=h.messages.filter(m=>m.type==='repair-complete').slice(-1)[0];assert.equal(done.log.entries[0].status,'applied',JSON.stringify(done.log.entries));assert.equal(h.child.fills[0].boundVariables.color.id,variable.id);assert.equal(done.remaining,0);
});
