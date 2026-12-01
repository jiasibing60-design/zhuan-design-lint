import { withTimeout } from './async';
import { isTeamColorCollection } from '../shared/spec';
import { knownTeamPaints, colorLibraryStatus, refreshKnownColorStyles, type PaintDefinition } from './color-library';
import { textLibraryStatus, refreshKnownTextStyles } from './typography';

export type TeamVariableDescriptor=LibraryVariable&{collection:string;collectionKey:string;libraryName:string;trustedTeam:true};
interface TeamInventory { collections:LibraryVariableCollection[];descriptors:TeamVariableDescriptor[];errors:string[];available:boolean }
let inventoryCache:{api:PluginAPI;root:DocumentNode;at:number;value:Promise<TeamInventory>}|undefined;
let resolutionStatus:{api:PluginAPI;root:DocumentNode;partial:boolean;expected:number;resolved:number;unavailable:number}|undefined;
export function reportTeamColorResolution(expected:number,resolved:number,unavailable:number) {
  if(resolutionStatus?.api!==figma||resolutionStatus.root!==figma.root)resolutionStatus=undefined;
  const current={api:figma,root:figma.root,partial:unavailable>0,expected,resolved,unavailable};
  if(!resolutionStatus?.partial||current.partial)resolutionStatus=current;
}
/** A named collection inside an unrelated library is not proof of the ZHUAN library's identity. */
export function trustedLibraryCollection(c:LibraryVariableCollection) {
  return c.libraryName?.trim()?isTeamColorCollection('',c.libraryName):isTeamColorCollection(c.name);
}
export function invalidateLibraryCatalog() {inventoryCache=undefined;resolutionStatus=undefined;}
export function teamColorInventory(force=false):Promise<TeamInventory> {
  const now=Date.now();
  if(!force&&inventoryCache?.api===figma&&inventoryCache.root===figma.root&&now-inventoryCache.at<30000)return inventoryCache.value;
  resolutionStatus=undefined;
  const value=(async()=>{
    try {
      const libraries=await withTimeout(figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync(),'读取团队颜色库',8000);
      const collections=libraries.filter(trustedLibraryCollection),errors:string[]=[];
      const descriptors=(await Promise.all(collections.map(async c=>{
        try {return (await withTimeout(figma.teamLibrary.getVariablesInLibraryCollectionAsync(c.key),'读取团队变量',8000)).map(v=>({...v,collection:c.libraryName||c.name,collectionKey:c.key,libraryName:c.libraryName,trustedTeam:true as const}));}
        catch {errors.push('团队颜色库读取失败，请检查 Figma 连接与库权限');return [];}
      }))).flat();
      return {collections,descriptors,errors,available:true};
    }catch{return {collections:[],descriptors:[],errors:['团队颜色库读取失败，请检查 Figma 连接与库权限'],available:false};}
  })();
  inventoryCache={api:figma,root:figma.root,at:now,value};return value;
}
export async function refreshLibraryStatus({refreshText=false,refreshPaint=false,force=true}:{refreshText?:boolean;refreshPaint?:boolean;force?:boolean}={}) {
  const [inventory]=await Promise.all([teamColorInventory(force),refreshText?refreshKnownTextStyles():Promise.resolve(),refreshPaint?refreshKnownColorStyles():Promise.resolve()]);
  const paint=colorLibraryStatus(),text=textLibraryStatus();
  const colorCount=inventory.descriptors.filter(v=>v.resolvedType==='COLOR').length;
  const resolved=resolutionStatus?.api===figma&&resolutionStatus.root===figma.root?resolutionStatus:undefined;
  const colorState=inventory.errors.length||paint.lastRefresh?.unavailable||resolved?.partial?'error':colorCount?'connected':paint.count?'cached':'disabled';
  const textState=text.lastRefresh?.unavailable?'error':text.count?(text.lastRefresh?'connected':'cached'):'empty';
  const checkedAt=new Date().toISOString();
  return {
    color:{state:colorState,count:colorCount||paint.count,collections:inventory.collections.length,variables:colorCount,styles:paint.count,resolvedVariables:resolved?.resolved,unavailableVariables:resolved?.unavailable,message:colorState==='connected'?'已读取团队颜色目录；匹配和应用时核对当前模式值':colorState==='cached'?'已记住团队颜色样式；当前未启用变量库':colorState==='error'?(resolved?.partial?`团队颜色值仅读取 ${resolved.resolved} / ${resolved.expected} 项，${resolved.unavailable} 项暂不可用；保留已匹配颜色，未匹配项参考静态色板，请重试`:paint.lastRefresh?.unavailable?'部分团队颜色样式已失效或不可访问，已移出可用候选':'团队颜色库读取失败；已记住的样式可重试刷新'):'未读取到 ZHUAN Design / zhuanzhuan Design 颜色库，请在资源面板启用'},
    text:{state:textState,count:text.count,sources:text.sources,unknownCount:text.unknownCount,message:textState==='connected'?'已刷新真实团队文字样式':textState==='cached'?'已记住团队文字样式，点击刷新验证权限与最新属性':textState==='error'?'部分文字样式已失效或不可访问，已移出可用候选':text.unknownCount?'已读取引用样式，但团队来源待确认；到团队源库同步已发布文字样式':'尚未读取团队文字样式；到团队源库同步一次已发布文字样式'},
    checkedAt,at:checkedAt
  };
}
/** Cache local inventories only for one preview. Team descriptors reuse a 30s file cache. */
export function createCandidateContext() {
  let texts:Promise<TextStyle[]>|undefined,paints:Promise<PaintDefinition[]>|undefined,variables:Promise<Variable[]>|undefined;
  let descriptors:Promise<TeamVariableDescriptor[]>|undefined;
  const collections=new Map<string,Promise<VariableCollection|null>>();
  const imported=new Map<string,Promise<Variable|null>>();
  const errors=new Set<string>();
  const context={
    texts:()=>texts??=withTimeout(figma.getLocalTextStylesAsync(),'读取文字样式'),
    paints:()=>paints??=withTimeout(figma.getLocalPaintStylesAsync(),'读取颜色样式').then(local=>{const known=knownTeamPaints();return [...local.map(s=>{const remembered=known.find(k=>k.key===s.key);return remembered?{id:s.id,key:s.key,name:s.name,paints:s.paints,remote:remembered.remote,trustedTeam:remembered.trustedTeam,source:remembered.source}:s;}),...known.filter(s=>!local.some(l=>l.key===s.key))];}),
    variables:()=>variables??=withTimeout(figma.variables.getLocalVariablesAsync('COLOR'),'读取颜色变量'),
    collection:(id:string)=>{if(!collections.has(id))collections.set(id,figma.variables.getVariableCollectionByIdAsync(id));return collections.get(id)!;},
    errors:()=>[...errors],
    paletteComplete:async()=>{const inventory=await teamColorInventory();return inventory.available&&inventory.errors.length===0&&errors.size===0;},
    imported:(key:string)=>{if(!imported.has(key))imported.set(key,withTimeout(figma.variables.importVariableByKeyAsync(key),'读取团队变量当前值',8000).catch(()=>{errors.add('团队颜色变量无法读取，请确认已启用库且 Figma 已联网');return null;}));return imported.get(key)!;},
    descriptors:()=>descriptors??=(async()=>{const inventory=await teamColorInventory();inventory.errors.forEach(e=>errors.add(e));if(inventory.available&&!inventory.collections.length)errors.add('当前文件未启用 ZHUAN Design / zhuanzhuan Design 颜色库，请在 Figma 资源面板启用');return inventory.descriptors;})(),
    collectionInfo:async(key:string)=>{const inventory=await teamColorInventory();return inventory.collections.find(c=>c.key===key);},
    teamCollection:async(c:VariableCollection|null)=>{
      if(!c)return false;
      const inventory=await teamColorInventory();
      if(inventory.collections.some(t=>t.key===c.key))return true;
      if(c.remote||!isTeamColorCollection('',figma.root?.name??''))return false;
      try{return await withTimeout(c.getPublishStatusAsync(),'核对团队集合发布状态',8000)!=='UNPUBLISHED';}catch{return false;}
    }
  };
  return context;
}
export type CandidateContext=ReturnType<typeof createCandidateContext>;
