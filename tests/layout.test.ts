import test from 'node:test';
import assert from 'node:assert/strict';
import { lintNode } from '../src/plugin/rules';
import { createSnapshotReader } from '../src/plugin/snapshot';
import { repairItem } from '../src/plugin/repairs';
import { importance } from '../src/shared/focus';
import { makeReport, makeCSV } from '../src/app/report';
import { FEEDBACK_GUIDELINES, LAYOUT_GUIDELINES, MANUAL_REVIEW, PLUGIN_VERSION, SPEC_TITLE, SPEC_URL, SPEC_VERSION } from '../src/shared/spec';
import { DEFAULT_SETTINGS, type NodeSnapshot, type TextRun, type ScanResult } from '../src/shared/types';

const node = (data:Partial<NodeSnapshot> = {}):NodeSnapshot => ({id:'layout',name:'模块',type:'FRAME',path:'页面 / 模块',...data});
const run = (data:Partial<TextRun> = {}):TextRun => ({start:0,end:2,text:'正文',styleId:'S:1',font:{family:'PingFang SC',style:'Regular'},size:22,fills:[],fillStyleId:'',...data});
const click = [{trigger:{type:'ON_CLICK'},actions:[{type:'URL',url:'https://example.com'}]}];
const frame = (data:object = {}) => ({id:'f',name:'测试',type:'FRAME',parent:null,width:48,height:48,visible:true,reactions:[],layoutMode:'HORIZONTAL',children:[],paddingTop:0,paddingRight:0,paddingBottom:0,paddingLeft:0,itemSpacing:8,primaryAxisAlignItems:'MIN',layoutWrap:'NO_WRAP',counterAxisSpacing:null,...data}) as unknown as SceneNode;
const layoutSettings = {...DEFAULT_SETTINGS,layout:true};

test('混合正文逐段核对固定像素行高，等效百分比和自动行高均需核对',()=>{
  const n = node({type:'TEXT',runs:[run({lineHeight:{unit:'PIXELS',value:32}}),run({start:2,end:4,size:30,lineHeight:{unit:'PERCENT',value:140}}),run({start:4,end:6,size:26,lineHeight:{unit:'AUTO'}})]});
  const issues = lintNode(n,DEFAULT_SETTINGS);
  assert.deepEqual(issues.map(({start,rule})=>({start,rule})),[
    {start:2,rule:'line-height-outside-spec'},
    {start:4,rule:'line-height-outside-spec'},
  ]);
  assert.match(issues[0].expected,/42 px/);
  assert.match(issues[1].expected,/36 px/);
  assert.deepEqual(lintNode(n,{...layoutSettings,dpScale:2}),issues);
  assert.deepEqual(lintNode(n,{...layoutSettings,text:false}),[]);
});

test('dp 换算独立于字号圆角标尺，零间距和浮点误差可通过',()=>{
  const n=node({layout:{spacing:[{field:'itemSpacing',label:'子项间距',value:8,step:8},{field:'paddingTop',label:'上内边距',value:0,step:8},{field:'paddingLeft',label:'左内边距',value:16.001,step:8}]}});
  assert.equal(lintNode(n,layoutSettings).length,0);
  assert.equal(lintNode(n,{...layoutSettings,scale:0.5}).length,0);
  assert.deepEqual(lintNode(n,{...layoutSettings,dpScale:2}).map(issue=>issue.field),['itemSpacing']);
  assert.equal(lintNode(n,{...layoutSettings,dpScale:2,checkSpec:false}).length,0);
  assert.equal(lintNode(n,{...DEFAULT_SETTINGS,dpScale:2}).length,0);
});

test('触控尺寸和间距临界值、2× 换算按两条独立规则提醒',()=>{
  assert.equal(lintNode(node({touch:{width:48,height:48},layout:{spacing:[],touchGap:8}}),layoutSettings).length,0);
  const n=node({touch:{width:48,height:47},layout:{spacing:[],touchGap:4}});
  assert.deepEqual(lintNode(n,layoutSettings).map(i=>i.rule),['touch-target-too-small','touch-target-gap-too-small']);
  assert.deepEqual(lintNode(n,DEFAULT_SETTINGS),[]);
  assert.equal(lintNode(node({touch:{width:96,height:96},layout:{spacing:[],touchGap:16}}),{...layoutSettings,dpScale:2}).length,0);
  assert.equal(lintNode(node({width:10,height:10} as Partial<NodeSnapshot>),layoutSettings).length,0);
});

test('快照保留文字行高；只有带有效点击或按下动作的节点作为触控目标',async()=>{
  const reader=createSnapshotReader();
  const text=frame({type:'TEXT',characters:'正文',getStyledTextSegments:()=>[{start:0,end:2,characters:'正文',textStyleId:'S:1',fontName:{family:'PingFang SC',style:'Regular'},fontSize:24,fills:[],fillStyleId:'',lineHeight:{unit:'PIXELS',value:30}}],layoutMode:undefined});
  assert.deepEqual((await reader(text)).runs![0].lineHeight,{unit:'PIXELS',value:30});
  assert.deepEqual((await reader(frame({reactions:click}))).touch,{width:48,height:48});
  assert.equal((await reader(frame({reactions:[{trigger:{type:'ON_CLICK'},actions:[]}]}))).touch,undefined);
  assert.equal((await reader(frame({reactions:[{trigger:{type:'ON_HOVER'},actions:[{type:'URL'}]}]}))).touch,undefined);
});

test('自动布局区分细小元素 4dp 与模块 8dp，隐藏和绝对定位内容不影响间距分类',async()=>{
  const reader=createSnapshotReader();
  const small=await reader(frame({children:[frame({type:'TEXT'}),frame({type:'VECTOR'}),frame({visible:false}),frame({layoutPositioning:'ABSOLUTE'})],paddingTop:4,itemSpacing:4}));
  assert.ok(small.layout!.spacing.every(s=>s.step===4));assert.equal(lintNode(small,layoutSettings).length,0);
  const module=await reader(frame({children:[frame(),frame()],paddingTop:4,itemSpacing:4}));
  assert.ok(module.layout!.spacing.every(s=>s.step===8));assert.equal(lintNode(module,layoutSettings).length,2);
  assert.deepEqual(lintNode(module,DEFAULT_SETTINGS),[]);
});

test('自动分布和换行不误用 itemSpacing 检查触控间距，普通布局不当作自动布局',async()=>{
  const reader=createSnapshotReader();const children=[frame({reactions:click}),frame({reactions:click})];
  const normal=await reader(frame({children,itemSpacing:4}));assert.equal(normal.layout!.touchGap,4);
  const automatic=await reader(frame({children,primaryAxisAlignItems:'SPACE_BETWEEN',itemSpacing:3}));
  assert.equal(automatic.layout!.touchGap,undefined);assert.ok(!automatic.layout!.spacing.some(s=>s.field==='itemSpacing'));
  const wrapped=await reader(frame({children,layoutWrap:'WRAP',counterAxisSpacing:3}));
  assert.equal(wrapped.layout!.touchGap,undefined);assert.ok(wrapped.layout!.spacing.some(s=>s.field==='counterAxisSpacing'));
  assert.equal((await reader(frame({layoutMode:'NONE'}))).layout,undefined);
});

test('布局提醒进入待核对且不提供自动修改，报告保留新规范与人工清单',async()=>{
  const n=node({touch:{width:40,height:40}});const issues=lintNode(n,layoutSettings);
  assert.equal(importance(issues[0]).priority,5);
  const item=await repairItem(issues[0],frame(),n,layoutSettings);assert.deepEqual(item.options,[]);assert.match(item.note,/人工确认/);
  const result:ScanResult={issues,ignored:[],scanned:1,skipped:0,unreadable:0,complete:true,scope:'selection',scopeNames:['模块'],pageName:'页面',pageId:'p',at:'2026-10-14',duration:1,settings:layoutSettings,notices:[]};
  const report=makeReport(result);
  assert.equal(report.version,PLUGIN_VERSION);
  assert.equal(report.spec.title,SPEC_TITLE);
  assert.equal(report.spec.version,SPEC_VERSION);
  assert.equal(report.spec.url,SPEC_URL);
  assert.deepEqual(report.layoutGuidelines,LAYOUT_GUIDELINES);
  assert.deepEqual(report.feedbackGuidelines,FEEDBACK_GUIDELINES);
  assert.deepEqual(report.manualReview,MANUAL_REVIEW);
  const csv=makeCSV(result);
  assert.match(csv,/人工核对/);
  assert.match(csv,/1dp = 1/);
  assert.ok(csv.includes(SPEC_URL));
});
