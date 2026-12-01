import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareRepair,verifyRepair,captureRepairState,repairItem,nearestUp} from '../src/plugin/repairs';
import {findCandidates,colorSimilarity} from '../src/plugin/candidates';
import {preferredCandidates} from '../src/plugin/preference';
import {setColorLibrary} from '../src/plugin/color-library';
import {DEFAULT_SETTINGS,type Issue,type RepairOption,type FixCandidate} from '../src/shared/types';
const paint=(v=17/255):SolidPaint=>({type:'SOLID',color:{r:v,g:v,b:v},opacity:1});
const issue=(data:Partial<Issue>={}):Issue=>({id:'i',fingerprint:'i',nodeId:'n',nodeName:'标题',nodeType:'RECTANGLE',path:'Page / 卡片 / 标题',category:'fill',severity:'error',rule:'missing-color-binding',title:'未绑定',actual:'#121212 · 100%',expected:'真实团队关联',field:'fills',paintIndex:0,suggestions:[],...data});
function variableFixture(noBinding=false) {
  const v:any={id:'v',key:'real-color-key',name:'文字/一级',remote:true,resolvedType:'COLOR',resolveForConsumer:()=>({value:{...paint().color,a:1}})};
  const node:any={type:'RECTANGLE',fills:[paint(18/255)],fillStyleId:'',setFillStyleIdAsync:async(id:string)=>{node.fillStyleId=id;}};
  const api:any={root:{name:'稿件'},variables:{getVariableByIdAsync:async()=>v,importVariableByKeyAsync:async()=>v,setBoundVariableForPaint:(p:SolidPaint,_:string,val:any)=>({...p,boundVariables:noBinding?{}:val?{color:{id:val.id,type:'VARIABLE_ALIAS'}}:{}})}};
  (globalThis as any).figma=api;
  const option:RepairOption={id:'candidate:v',label:'文字/一级',detail:'',action:{kind:'candidate',candidate:{id:'v',key:v.key,remote:true,trustedTeam:true,name:v.name,kind:'colorVariable',similarity:99.6}}};
  return {node,api,v,option};
}
test('团队 95% 近似颜色能规整为真实变量值并读回关联，setter无绑定不能算完成',async()=>{
  const i=issue();let {node,option}=variableFixture();await(await prepareRepair(i,node,option))();await verifyRepair(i,node,option);assert.equal(node.fills[0].color.r,17/255);
  ({node,option}=variableFixture(true));const restore=await captureRepairState(i,node,option);await(await prepareRepair(i,node,option))();await assert.rejects(()=>verifyRepair(i,node,option),/绑定读回失败/);await restore();assert.equal(node.fills[0].color.r,18/255);
});
test('变量导入错误 key 在修改前失败；修复后错误 key 也读回失败',async()=>{
  const {node,v,option,api}=variableFixture();api.variables.importVariableByKeyAsync=async()=>({...v,key:'wrong'});await assert.rejects(()=>prepareRepair(issue(),node,option),/不同的库 key/);assert.equal(node.fills[0].color.r,18/255);
  api.variables.importVariableByKeyAsync=async()=>v;await(await prepareRepair(issue(),node,option))();api.variables.getVariableByIdAsync=async()=>({...v,key:'wrong'});await assert.rejects(()=>verifyRepair(issue(),node,option),/key 读回不符/);
});
function textFixture() {
  const font={family:'PingFang SC',style:'Regular'};
  const style:any={id:'s',key:'text-key',type:'TEXT',fontName:font,fontSize:24,lineHeight:{unit:'PIXELS',value:32},letterSpacing:{unit:'PIXELS',value:0},textCase:'ORIGINAL',textDecoration:'NONE',paragraphIndent:0,paragraphSpacing:0};
  const segments:any[]=[{start:0,end:1,fontName:font,fontSize:24,lineHeight:style.lineHeight,letterSpacing:style.letterSpacing,textCase:style.textCase,textDecoration:style.textDecoration,paragraphIndent:0,paragraphSpacing:0,textStyleId:'',fillStyleId:'',fills:[],boundVariables:{}},{start:1,end:2,fontName:font,fontSize:24,lineHeight:style.lineHeight,letterSpacing:style.letterSpacing,textCase:style.textCase,textDecoration:style.textDecoration,paragraphIndent:0,paragraphSpacing:0,textStyleId:'',fillStyleId:'',fills:[],boundVariables:{}}];
  let partial=false;
  const node:any={type:'TEXT',leadingTrim:undefined,getRangeFontName:()=>font,getRangeFontSize:()=>24,getRangeLineHeight:()=>style.lineHeight,getRangeLetterSpacing:()=>style.letterSpacing,getRangeTextCase:()=>style.textCase,getRangeTextDecoration:()=>style.textDecoration,getRangeParagraphIndent:()=>0,getRangeParagraphSpacing:()=>0,getStyledTextSegments:()=>segments.map(s=>({...s})),setRangeTextStyleIdAsync:async(_s:number,_e:number,id:string)=>{segments[0].textStyleId=id;if(!partial)segments[1].textStyleId=id;}};
  (globalThis as any).figma={loadFontAsync:async()=>{},getStyleByIdAsync:async()=>style,importStyleByKeyAsync:async()=>style};
  const option:RepairOption={id:'candidate:s',label:'正文',detail:'',action:{kind:'candidate',candidate:{id:'s',key:style.key,remote:true,trustedTeam:true,name:'正文',kind:'textStyle'}}};
  return {node,style,segments,option,setPartial:()=>partial=true};
}
test('混合文字逐段验证关联，部分setter成功不算全部完成；覆盖区间必须完整',async()=>{
  const i=issue({category:'text',field:'text',rule:'missing-text-style',start:0,end:2});const {node,option,setPartial,segments}=textFixture();setPartial();await(await prepareRepair(i,node,option))();await assert.rejects(()=>verifyRepair(i,node,option),/部分文字区间/);segments[1].textStyleId='s';await verifyRepair(i,node,option);segments[1].start=2;await assert.rejects(()=>verifyRepair(i,node,option),/读回不完整/);
});
test('颜色样式setter完成但未关联真实id时验证失败',async()=>{
  const p=paint(),style:any={id:'p',key:'paint-key',type:'PAINT',remote:true,name:'文字/一级',paints:[p]};setColorLibrary([{...style,trustedTeam:true}]);
  const node:any={type:'RECTANGLE',fills:[p],fillStyleId:'',setFillStyleIdAsync:async()=>{}};
  (globalThis as any).figma={getLocalPaintStylesAsync:async()=>[],getStyleByIdAsync:async()=>style,importStyleByKeyAsync:async()=>style,variables:{getLocalVariablesAsync:async()=>[]},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}};
  const option:RepairOption={id:'candidate:library-paint:paint-key',label:style.name,detail:'',action:{kind:'candidate',candidate:{id:'library-paint:paint-key',key:style.key,remote:true,trustedTeam:true,name:style.name,kind:'paintStyle'}}};
  await(await prepareRepair(issue(),node,option))();await assert.rejects(()=>verifyRepair(issue(),node,option),/未关联目标值/);node.fillStyleId=style.id;await verifyRepair(issue(),node,option);setColorLibrary([]);
});
test('近似色仅可信团队目标，透明度不同排除，exact优先，等值歧义保留选择',async()=>{
  assert.ok(colorSimilarity(paint(18/255).color,paint().color)>99);
  const mk=(id:string,name:string,score:number,trustedTeam=true):FixCandidate=>({id,name,kind:'colorVariable',similarity:score,trustedTeam});
  const i=issue({start:0,end:2});
  assert.deepEqual(preferredCandidates(i,[mk('wrong','文字/一级',99,false),mk('right','文字/一级',98)]).map(c=>c.id),['right']);
  assert.deepEqual(preferredCandidates(i,[mk('exact','本地黑',100,false),mk('close','文字/一级',99)]).map(c=>c.id),['close']);
  assert.equal(preferredCandidates(i,[mk('disabled','文字/禁用',99),mk('placeholder','文字/占位',99)]).length,2);
  const {node,api,v}=variableFixture();api.getLocalPaintStylesAsync=async()=>[];api.variables.getLocalVariablesAsync=async()=>[];api.teamLibrary={getAvailableLibraryVariableCollectionsAsync:async()=>[{key:'c',libraryName:'ZHUAN Design',name:'Colors'}],getVariablesInLibraryCollectionAsync:async()=>[{key:v.key,name:v.name,resolvedType:'COLOR'}]};
  const candidates=await findCandidates(i,node);assert.equal(candidates[0].trustedTeam,true);assert.ok(candidates[0].similarity!>99);
  v.resolveForConsumer=()=>({value:{...paint().color,a:0.7}});assert.equal((await findCandidates(i,node)).length,0);
});
test('间距与圆角规整，行高按字号配对，触控尺寸仍人工',async()=>{
  assert.equal(nearestUp([8,12],10),12);
  const node:any={type:'FRAME',itemSpacing:7,boundVariables:{},setBoundVariable:(_f:string,_v:any)=>{}};
  const i=issue({category:'layout',rule:'layout-spacing-outside-spec',field:'itemSpacing',actual:'7'});
  const snapshot:any={layout:{spacing:[{field:'itemSpacing',label:'间距',value:7,step:8}]}};
  let item=await repairItem(i,node,snapshot,DEFAULT_SETTINGS);assert.equal(item.options.find(o=>o.automatic)!.label,'8');const option=item.options.find(o=>o.automatic)!;
  const restore=await captureRepairState(i,node,option);await(await prepareRepair(i,node,option))();await verifyRepair(i,node,option);await restore();assert.equal(node.itemSpacing,7);
  snapshot.layout.spacing[0].value=1;item=await repairItem(i,node,snapshot,DEFAULT_SETTINGS);assert.equal(item.options.find(o=>o.automatic)!.label,'8');
  item=await repairItem({...i,rule:'touch-target-too-small'},node,snapshot,DEFAULT_SETTINGS);assert.equal(item.options.length,0);
  const text:any={type:'TEXT',getStyledTextSegments:()=>[{start:0,end:2,fontName:{family:'PingFang SC',style:'Regular'},lineHeight:{unit:'PIXELS',value:text.height},boundVariables:{}}],setRangeBoundVariable:()=>{},setRangeLineHeight:(_s:number,_e:number,h:any)=>text.height=h.value,height:31};
  (globalThis as any).figma={loadFontAsync:async()=>{}};
  const line=issue({category:'text',rule:'line-height-outside-spec',field:'lineHeight',start:0,end:2});item=await repairItem(line,text,{runs:[{start:0,end:2,text:'中文',font:{family:'PingFang SC',style:'Regular'},size:22,lineHeight:{unit:'PIXELS',value:31}}]} as any,DEFAULT_SETTINGS);
  assert.equal(item.options.find(o=>o.automatic)!.label,'32 px');await(await prepareRepair(line,text,item.options.find(o=>o.automatic)!))();await verifyRepair(line,text,item.options.find(o=>o.automatic)!);
});
test('混合文字颜色变量逐段读回，文字颜色绑定前已加载区间字体',async()=>{
  const p=paint(),v:any={id:'v',key:'real-text-fill',name:'文字/一级',resolvedType:'COLOR',resolveForConsumer:()=>({value:{...p.color,a:1}})};
  const segments:any[]=[{start:0,end:1,fontName:{family:'PingFang SC',style:'Regular'},fills:[p],fillStyleId:'',boundVariables:{}},{start:1,end:2,fontName:{family:'Akrobat',style:'ExtraBold'},fills:[p],fillStyleId:'',boundVariables:{}}];let loads=0;
  const node:any={type:'TEXT',getStyledTextSegments:()=>segments.map(s=>({...s})),getRangeFills:()=>segments[0].fills,getRangeFillStyleId:()=>'',setRangeFillStyleIdAsync:async()=>{},setRangeFills:(_s:number,_e:number,paints:Paint[])=>{assert.equal(loads,2);segments[0].fills=paints;}};
  (globalThis as any).figma={loadFontAsync:async()=>{loads++;},variables:{getVariableByIdAsync:async()=>v,importVariableByKeyAsync:async()=>v,setBoundVariableForPaint:(from:Paint,_f:string,target:any)=>({...from,boundVariables:{color:{id:target.id,type:'VARIABLE_ALIAS'}}})}};
  const i=issue({start:0,end:2,nodeType:'TEXT'}),option:RepairOption={id:'candidate:v',label:'文字/一级',detail:'',action:{kind:'candidate',candidate:{id:v.id,key:v.key,remote:true,trustedTeam:true,kind:'colorVariable',name:v.name}}};
  await(await prepareRepair(i,node,option))();await assert.rejects(()=>verifyRepair(i,node,option),/绑定读回失败/);segments[1].fills=segments[0].fills;await verifyRepair(i,node,option);
});
test('已应用的新样式验证失败后恢复原先无样式关联',async()=>{
  const style:any={id:'new',key:'new-paint',type:'PAINT',paints:[paint()],name:'文字/一级',remote:false};const node:any={type:'RECTANGLE',fills:[paint()],fillStyleId:'',setFillStyleIdAsync:async(id:string)=>{node.fillStyleId=id;}};
  (globalThis as any).figma={getLocalPaintStylesAsync:async()=>[style],getStyleByIdAsync:async()=>style,variables:{getLocalVariablesAsync:async()=>[]},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}};
  const option:RepairOption={id:'candidate:new',label:'颜色',detail:'',action:{kind:'candidate',candidate:{id:style.id,key:style.key,name:style.name,kind:'paintStyle'}}};const i=issue(),restore=await captureRepairState(i,node,option);
  await(await prepareRepair(i,node,option))();assert.equal(node.fillStyleId,'new');await restore();assert.equal(node.fillStyleId,'');
});
test('团队规范候选使用当前真实色号，旧静态色板不同也可改色，预览后变模式才拒绝',async()=>{
  const i=issue({rule:'token-value-mismatch'}),current={r:16/255,g:16/255,b:16/255,a:1};
  const variable:any={id:'new-color',key:'new-color-key',name:'文字/一级',resolvedType:'COLOR',remote:true,variableCollectionId:'c',resolveForConsumer:()=>({value:current})};
  const node:any={type:'RECTANGLE',fills:[paint(.8)],fillStyleId:'',setFillStyleIdAsync:async(id:string)=>node.fillStyleId=id};
  (globalThis as any).figma={root:{name:'稿件'},getLocalPaintStylesAsync:async()=>[],variables:{getLocalVariablesAsync:async()=>[],importVariableByKeyAsync:async()=>variable,getVariableByIdAsync:async()=>variable,setBoundVariableForPaint:(p:SolidPaint,_f:string,v:any)=>({...p,boundVariables:{color:{id:v.id,type:'VARIABLE_ALIAS'}}})},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[{key:'team',name:'Colors',libraryName:'ZHUAN Design'}],getVariablesInLibraryCollectionAsync:async()=>[{key:variable.key,name:variable.name,resolvedType:'COLOR'}]}};
  const item=await repairItem(i,node,{fills:[paint(.8)]} as any,DEFAULT_SETTINGS),option=item.options.find(o=>o.id==='variable:library:new-color-key')!;
  assert.match(option.label,/#101010/);assert.equal((option.action as any).candidate.colorValue.r,16/255);
  await(await prepareRepair(i,node,option))();await verifyRepair(i,node,option);assert.equal(node.fills[0].color.r,16/255);
  current.r=15/255;await assert.rejects(()=>prepareRepair(i,node,option),/预览后已更新/);
});
test('绑定helper的返回对象直接用于图层，旧样式必须先清除；远程导入id可变key保持一致',async()=>{
  const i=issue(),v:any={id:'imported-new-id',key:'stable-key',name:'文字/一级',resolvedType:'COLOR',remote:true,resolveForConsumer:()=>({value:{...paint().color,a:.7}})};
  let bound:any,writes=0;const initial={...paint(18/255),opacity:.7};
  const node:any={type:'RECTANGLE',fillStyleId:'old-style',get fills(){return this._fills;},set fills(value:any){assert.equal(this.fillStyleId,'');assert.equal(value[0],bound);writes++;this._fills=value;},_fills:[initial],setFillStyleIdAsync:async(id:string)=>{node.fillStyleId=id;}};
  (globalThis as any).figma={variables:{importVariableByKeyAsync:async()=>v,getVariableByIdAsync:async(id:string)=>{assert.equal(id,v.id);return v;},setBoundVariableForPaint:(p:SolidPaint,_f:string,variable:any)=>{assert.equal(p.color.r,17/255);assert.equal(p.opacity,.7);bound=Object.freeze({...p,boundVariables:{color:{id:variable.id,type:'VARIABLE_ALIAS'}}});return bound;}}};
  const option:RepairOption={id:'candidate:old-import-id',label:'文字/一级',detail:'',action:{kind:'candidate',candidate:{id:'old-import-id',key:v.key,remote:true,trustedTeam:true,name:v.name,kind:'colorVariable',colorValue:{...paint().color,a:.7}}}};
  await(await prepareRepair(i,node,option))();await verifyRepair(i,node,option);assert.equal(writes,1);assert.equal(node.fills[0].boundVariables.color.id,v.id);
});
test('守卫不读取团队库或消费者值，元数据失败不能改变指纹；真颜色及模式变更仍检测',async()=>{
  const {repairGuard}=await import('../src/plugin/repairs');
  const node:any={id:'n',name:'标题',type:'RECTANGLE',fills:[{...paint(18/255),boundVariables:{color:{id:'old',type:'VARIABLE_ALIAS'}}}],fillStyleId:'',boundVariables:{},explicitVariableModes:{c:'light'},resolvedVariableModes:{c:'light'},parent:{id:'p',name:'Page',type:'PAGE',visible:true,locked:false,parent:null}};
  let reads=0;(globalThis as any).figma={variables:{getVariableByIdAsync:async()=>{reads++;throw Error('offline');}},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>{reads++;throw Error('offline');}}};
  const before=await repairGuard(node);assert.equal(await repairGuard(node),before);assert.equal(reads,0);node.fills[0].color={r:0,g:0,b:0};assert.notEqual(await repairGuard(node),before);node.fills=[{...paint(18/255),boundVariables:{color:{id:'old',type:'VARIABLE_ALIAS'}}}];node.resolvedVariableModes.added='default';assert.equal(await repairGuard(node),before);node.explicitVariableModes.c='dark';assert.notEqual(await repairGuard(node),before);
});
test('修复绑定保留RGBA透明度和Figma浮点误差，真正透明度变化仍拒绝',async()=>{
  const {node,v,option}=variableFixture();node.fills[0]={...paint(18/255),opacity:.7};v.resolveForConsumer=()=>({value:{...paint().color,a:.7}});
  await(await prepareRepair(issue(),node,option))();node.fills[0].color.r+=0.000001;node.fills[0].opacity=.700001;await verifyRepair(issue(),node,option);node.fills[0].opacity=.65;await assert.rejects(()=>verifyRepair(issue(),node,option),/透明度读回/);
});
test('团队颜色样式缓存id更换但key不变可导入近似值；同层另一填充保持原样',async()=>{
  const current=paint(18/255),keep:SolidPaint={type:'SOLID',color:{r:1,g:0,b:0},opacity:1},style:any={id:'new-imported-style',key:'stable-style-key',name:'文字/一级',type:'PAINT',remote:true,paints:[paint(),keep]};
  setColorLibrary([{...style,id:'old-cached-style',trustedTeam:true}]);
  const node:any={type:'RECTANGLE',fills:[current,keep],fillStyleId:'',setFillStyleIdAsync:async(id:string)=>{node.fillStyleId=id;node.fills=style.paints;}};
  (globalThis as any).figma={getLocalPaintStylesAsync:async()=>[style],getStyleByIdAsync:async()=>style,importStyleByKeyAsync:async()=>style,variables:{getLocalVariablesAsync:async()=>[]},teamLibrary:{getAvailableLibraryVariableCollectionsAsync:async()=>[]}};
  const option:RepairOption={id:'candidate:old-cached-style',label:style.name,detail:'',action:{kind:'candidate',candidate:{id:'old-cached-style',key:style.key,name:style.name,remote:true,trustedTeam:true,kind:'paintStyle'}}};
  await(await prepareRepair(issue(),node,option))();await verifyRepair(issue(),node,option);assert.equal(node.fillStyleId,style.id);assert.equal(node.fills[1],keep);setColorLibrary([]);
});
