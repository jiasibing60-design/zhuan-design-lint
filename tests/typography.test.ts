import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryTextCandidates,resolveTextCandidate,setTextLibrary,rememberTextStyles,textLibraryStatus,matchesTextStyle} from '../src/plugin/typography';
import {repairItem,prepareRepair} from '../src/plugin/repairs';
import {DEFAULT_SETTINGS,type Issue} from '../src/shared/types';
const style:any={id:'remote:style',key:'published-key',name:'正文/24 Medium',type:'TEXT',remote:true,fontName:{family:'PingFang SC',style:'Medium'},fontSize:24,lineHeight:{unit:'PIXELS',value:32},letterSpacing:{unit:'PIXELS',value:0},textCase:'ORIGINAL',textDecoration:'NONE',paragraphIndent:0,paragraphSpacing:0,leadingTrim:'NONE'};
const issue={id:'text',nodeId:'t',rule:'missing-text-style',category:'text',field:'text',start:2,end:4} as Issue;
function fixture() {
  const calls:any[]=[];
  const node:any={type:'TEXT',getRangeFontName:()=>style.fontName,getRangeFontSize:()=>24,getRangeLineHeight:()=>style.lineHeight,getRangeLetterSpacing:()=>style.letterSpacing,getRangeTextCase:()=>style.textCase,getRangeTextDecoration:()=>style.textDecoration,getRangeParagraphIndent:()=>0,getRangeParagraphSpacing:()=>0,paragraphIndent:99,paragraphSpacing:99,leadingTrim:'NONE',setRangeTextStyleIdAsync:async(...args:any[])=>calls.push(['apply',...args])};
  const api:any={getLocalTextStylesAsync:async()=>[],importStyleByKeyAsync:async(key:string)=>{calls.push(['import',key]);return style;},getStyleByIdAsync:async()=>style,loadFontAsync:async()=>{},clientStorage:{setAsync:async(...args:any[])=>calls.push(['save',...args])},root:{name:'团队库源文件'}};
  (globalThis as any).figma=api;setTextLibrary([{...style,source:'团队库',trustedTeam:true}]);return {node,calls,api};
}
test('真实团队样式按 key 导入并关联到问题区间，优先于本地重复样式',async()=>{
  const {node,calls,api}=fixture();api.getLocalTextStylesAsync=async()=>[{...style,id:'local-duplicate',key:'local',remote:false}];
  const snapshot:any={runs:[{start:2,end:4,text:'正文',font:style.fontName,size:24,fills:[]}]};
  const item=await repairItem(issue,node,snapshot,DEFAULT_SETTINGS);assert.equal(item.options.filter(o=>o.automatic).length,1);const option=item.options.find(o=>o.automatic)!;assert.equal(option.action.kind,'candidate');
  await(await prepareRepair(issue,node,option))();assert.deepEqual(calls,[['import','published-key'],['apply',2,4,'remote:style']]);
});
test('两个团队文字样式同值时不自动选择；行高、字距、段落混合值不相符不匹配',async()=>{
  const {node}=fixture();setTextLibrary([{...style,source:'库',trustedTeam:true},{...style,key:'second',source:'库',trustedTeam:true,name:'另一个用途'}]);
  const item=await repairItem(issue,node,{runs:[]} as any,DEFAULT_SETTINGS);assert.ok(item.options.every(o=>!o.automatic));
  node.getRangeLineHeight=()=>({unit:'PIXELS',value:30});assert.equal(libraryTextCandidates(issue,node,[]).length,0);
  node.getRangeLineHeight=()=>style.lineHeight;node.getRangeParagraphSpacing=()=>Symbol('mixed');assert.equal(matchesTextStyle(node,issue,style),false);
});
test('发布样式变更或失去权限时不修改文字',async()=>{
  const {node,api,calls}=fixture();const c=libraryTextCandidates(issue,node,[])[0];api.importStyleByKeyAsync=async()=>({...style,fontSize:28});await assert.rejects(()=>resolveTextCandidate(c,node,issue),/已更新/);assert.equal(calls.length,0);
  api.importStyleByKeyAsync=async()=>{throw Error('forbidden');};await assert.rejects(()=>resolveTextCandidate(c,node,issue),/无法导入/);assert.equal(calls.length,0);
});
test('同步仅保留已发布文字样式，不把未发布本地样式伪装为团队库',async()=>{
  const {api,calls}=fixture();setTextLibrary([]);api.getLocalTextStylesAsync=async()=>[{...style,remote:false,key:'draft',getPublishStatusAsync:async()=> 'UNPUBLISHED'},{...style,remote:false,key:'published',getPublishStatusAsync:async()=> 'CURRENT'}];
  assert.equal(await rememberTextStyles([],true),1);assert.equal(textLibraryStatus().count,1);assert.equal(calls[0][1],'zhuan-design-lint-text-library-v1');
});
test('Figma 返回 mixed symbol 时同步数据保持可序列化，不会让操作卡住',async()=>{
  const {api,calls}=fixture();setTextLibrary([]);api.getLocalTextStylesAsync=async()=>[{...style,leadingTrim:Symbol('mixed'),remote:false,key:'serializable',getPublishStatusAsync:async()=> 'CURRENT'}];
  assert.equal(await rememberTextStyles([],true),1);assert.equal(calls[0][2][0].leadingTrim,undefined);
  api.getLocalTextStylesAsync=async()=>[{...style,fontName:Symbol('mixed'),remote:false,key:'invalid',getPublishStatusAsync:async()=> 'CURRENT'}];assert.equal(await rememberTextStyles([],true),0);assert.equal(textLibraryStatus().count,1);
});
