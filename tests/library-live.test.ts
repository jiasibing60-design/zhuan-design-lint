import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandidateContext,invalidateLibraryCatalog,refreshLibraryStatus,trustedLibraryCollection } from '../src/plugin/catalog';
import { createSnapshotReader,invalidateSnapshotLibraryCache } from '../src/plugin/snapshot';
import { setTextLibrary,refreshKnownTextStyles,isKnownTeamTextKey,textLibraryStatus,rememberTextStyles } from '../src/plugin/typography';
import { setColorLibrary } from '../src/plugin/color-library';
import { lintNode } from '../src/plugin/rules';
import { DEFAULT_SETTINGS,type NodeSnapshot } from '../src/shared/types';
const blue={r:0.08,g:0.22,b:0.7,a:1};
const paint={type:'SOLID',color:{r:blue.r,g:blue.g,b:blue.b},opacity:1} as SolidPaint;
const collection:any={id:'C:team',key:'real-collection-key',name:'ZHUAN / Color',remote:true};
const variable:any={id:'V:team',key:'real-variable-key',name:'业务/更新颜色',variableCollectionId:collection.id,resolvedType:'COLOR',remote:true,resolveForConsumer:()=>({value:blue})};
function setup() {
  const api:any={root:{name:'设计稿'},getStyleByIdAsync:async()=>null,getLocalPaintStylesAsync:async()=>[],getLocalTextStylesAsync:async()=>[],clientStorage:{setAsync:async()=>{}},
    variables:{getLocalVariablesAsync:async()=>[],getVariableByIdAsync:async()=>variable,getVariableCollectionByIdAsync:async()=>collection,importVariableByKeyAsync:async()=>variable},
    teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{name:'Color',key:collection.key,libraryName:'zhuanzhuan Design'}],getVariablesInLibraryCollectionAsync:async()=>[{name:variable.name,key:variable.key,resolvedType:'COLOR'}]}};
  (globalThis as any).figma=api;setTextLibrary([]);setColorLibrary([]);invalidateLibraryCatalog();invalidateSnapshotLibraryCache();return api;
}
const rectangle=(bound=false):any=>({id:'1',name:'卡片',type:'RECTANGLE',parent:null,fills:[bound?{...paint,boundVariables:{color:{type:'VARIABLE_ALIAS',id:variable.id}}}:paint],fillStyleId:''});
test('团队实际新颜色匹配时只报未关联，已关联时不被旧规范快照误报',async()=>{
  setup();const reader=createSnapshotReader();
  const unbound=await reader(rectangle());assert.equal(unbound.fills![0].teamMatch,true);
  assert.deepEqual(lintNode(unbound,DEFAULT_SETTINGS).map(i=>i.rule),['missing-color-binding']);
  const bound=await reader(rectangle(true));assert.equal(bound.fills![0].binding!.teamColor,true);assert.equal(bound.fills![0].binding!.libraryName,'zhuanzhuan Design');
  assert.deepEqual(lintNode(bound,DEFAULT_SETTINGS),[]);
});
test('已读取真实团队色板后不继续以旧快照放行；未连通时使用静态 fallback',async()=>{
  const api=setup();const old=rectangle();old.fills=[{type:'SOLID',color:{r:17/255,g:17/255,b:17/255},opacity:1}];
  const current=await createSnapshotReader()(old);assert.equal(current.fills![0].teamPaletteAvailable,true);
  assert.deepEqual(lintNode(current,DEFAULT_SETTINGS).map(i=>i.rule),['missing-color-binding','color-outside-spec']);
  api.teamLibrary.getAvailableLibraryVariableCollectionsAsync=async()=>[];invalidateLibraryCatalog();invalidateSnapshotLibraryCache();
  const fallback=await createSnapshotReader()(old);assert.equal(fallback.fills![0].teamPaletteAvailable,false);
  assert.deepEqual(lintNode(fallback,DEFAULT_SETTINGS).map(i=>i.rule),['missing-color-binding']);
});
test('其他库中同名 ZHUAN 集合不能冒充指定团队库，未连通时使用静态色板',async()=>{
  const api=setup();api.teamLibrary.getAvailableLibraryVariableCollectionsAsync=async()=>[{name:'ZHUAN / Color',key:collection.key,libraryName:'Other business'}];
  assert.equal(trustedLibraryCollection({name:'ZHUAN / Color',key:'c',libraryName:'Other business'}),false);
  const snapshot=await createSnapshotReader()(rectangle(true));assert.equal(snapshot.fills![0].binding!.teamColor,false);assert.equal(snapshot.fills![0].binding!.verifiedCollection,false);
  assert.deepEqual(lintNode(snapshot,DEFAULT_SETTINGS).map(i=>i.rule),['color-outside-spec']);
  assert.equal((await refreshLibraryStatus({force:false})).color.state,'disabled');
});
test('团队颜色库存读取失败显式反馈，不把缓存样式声称为已连接',async()=>{
  const api=setup();api.teamLibrary.getAvailableLibraryVariableCollectionsAsync=async()=>{throw new Error('offline');};
  setColorLibrary([{key:'paint',name:'文字/一级',paints:[paint],trustedTeam:true}]);
  const status=await refreshLibraryStatus();assert.equal(status.color.state,'error');assert.equal(status.color.count,1);
  api.teamLibrary.getAvailableLibraryVariableCollectionsAsync=async()=>[];
  assert.equal((await refreshLibraryStatus()).color.state,'cached');
});
test('刷新文字真实 key 获取新版属性，失效 key 移出候选且保留明确状态',async()=>{
  const api=setup();const style:any={type:'TEXT',key:'accessible',name:'正文/新版',fontName:{family:'PingFang SC',style:'Regular'},fontSize:26,lineHeight:{unit:'PIXELS',value:32},letterSpacing:{unit:'PIXELS',value:0},textCase:'ORIGINAL',textDecoration:'NONE',paragraphIndent:0,paragraphSpacing:0};
  setTextLibrary([{...style,fontSize:24,source:'zhuanzhuan Design',trustedTeam:true},{...style,key:'deleted',source:'zhuanzhuan Design',trustedTeam:true}]);
  let saved:any;api.clientStorage.setAsync=async(_k:string,v:any)=>saved=v;
  api.importStyleByKeyAsync=async(key:string)=>{if(key==='deleted')throw new Error('forbidden');return style;};
  const status=await refreshKnownTextStyles();assert.equal(status.count,1);assert.equal(status.lastRefresh!.unavailable,1);assert.equal(saved[0].fontSize,26);assert.equal(isKnownTeamTextKey('deleted'),false);
  assert.equal((await refreshLibraryStatus({force:false})).text.state,'error');
});
test('自动学习其他已发布本地文字样式仅记住引用，不伪装为已确认团队库',async()=>{
  const api=setup();const style:any={type:'TEXT',id:'S:local',key:'local-published',remote:false,name:'Body',fontName:{family:'PingFang SC',style:'Regular'},fontSize:24,lineHeight:{unit:'AUTO'},letterSpacing:{unit:'PIXELS',value:0},textCase:'ORIGINAL',textDecoration:'NONE',paragraphIndent:0,paragraphSpacing:0,getPublishStatusAsync:async()=>'CURRENT'};
  api.getLocalTextStylesAsync=async()=>[style];
  await rememberTextStyles([],true,{confirmSource:false});assert.equal(textLibraryStatus().count,0);assert.equal(textLibraryStatus().unknownCount,1);assert.equal(isKnownTeamTextKey(style.key),false);
  await rememberTextStyles([],true,{confirmSource:true});assert.equal(isKnownTeamTextKey(style.key),true);
});
test('同一文件批量 reader 复用库存与导入，变量值仍按每个消费图层读取',async()=>{
  const api=setup();let inventories=0,imports=0;api.teamLibrary.getAvailableLibraryVariableCollectionsAsync=async()=>{inventories++;return [{name:'Color',key:collection.key,libraryName:'zhuanzhuan Design'}];};api.variables.importVariableByKeyAsync=async()=>{imports++;return variable;};
  await createSnapshotReader()(rectangle());await createSnapshotReader()(rectangle());
  assert.equal(inventories,1);assert.equal(imports,1);
  const context=createCandidateContext();assert.equal(await context.teamCollection(collection),true);
});
test('部分团队颜色无法导入不把其他正确色误报色板外，状态说明实际可用数量',async()=>{
  const api=setup();api.teamLibrary.getVariablesInLibraryCollectionAsync=async()=>[{name:variable.name,key:variable.key,resolvedType:'COLOR'},{name:'文字/一级',key:'unavailable',resolvedType:'COLOR'}];
  api.variables.importVariableByKeyAsync=async(key:string)=>{if(key==='unavailable')throw new Error('forbidden');return variable;};
  const old=rectangle();old.fills=[{type:'SOLID',color:{r:17/255,g:17/255,b:17/255},opacity:1}];
  const snapshot=await createSnapshotReader()(old);assert.equal(snapshot.fills![0].teamPaletteAvailable,false);
  assert.deepEqual(lintNode(snapshot,DEFAULT_SETTINGS).map(i=>i.rule),['missing-color-binding']);
  const status=await refreshLibraryStatus({force:false});assert.equal(status.color.state,'error');assert.equal(status.color.resolvedVariables,1);assert.equal(status.color.unavailableVariables,1);assert.match(status.color.message,/1 \/ 2/);
  const matched=await createSnapshotReader()(rectangle());assert.equal(matched.fills![0].teamMatch,true);assert.deepEqual(lintNode(matched,DEFAULT_SETTINGS).map(i=>i.rule),['missing-color-binding']);
});
test('导入成功但当前消费者模式无法解析时不把部分色板当完整规范',async()=>{
  const api=setup();const broken={...variable,id:'V:mode',key:'unresolved-mode',resolveForConsumer:()=>{throw new Error('mode unavailable');}};
  api.teamLibrary.getVariablesInLibraryCollectionAsync=async()=>[{name:variable.name,key:variable.key,resolvedType:'COLOR'},{name:'文字/一级',key:broken.key,resolvedType:'COLOR'}];api.variables.importVariableByKeyAsync=async(key:string)=>key===broken.key?broken:variable;
  const snapshot=await createSnapshotReader()(rectangle());assert.equal(snapshot.fills![0].teamMatch,true);assert.equal(snapshot.fills![0].teamPaletteAvailable,false);
  const status=await refreshLibraryStatus({force:false});assert.equal(status.color.state,'error');assert.equal(status.color.unavailableVariables,1);
});
