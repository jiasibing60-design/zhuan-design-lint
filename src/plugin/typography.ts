import { withTimeout } from './async';
import type { FixCandidate, Issue } from '../shared/types';

export const TEXT_LIBRARY_KEY = 'zhuan-design-lint-text-library-v1';
export type TextDefinition = Pick<TextStyle, 'fontName'|'fontSize'|'lineHeight'|'letterSpacing'|'textCase'|'textDecoration'|'paragraphIndent'|'paragraphSpacing'> & { leadingTrim?: TextStyle['leadingTrim'] };
export interface LibraryTextStyle extends TextDefinition { key:string; name:string; source:string; trustedTeam?:boolean }
let library:LibraryTextStyle[]=[];
let lastRefresh:{at:string;unavailable:number;verified:number}|undefined;
export function setTextLibrary(value:unknown) {
  library=Array.isArray(value)?value.filter(s=>s&&typeof s.key==='string'&&typeof s.name==='string'&&s.fontName&&typeof s.fontSize==='number'):[];
  lastRefresh=undefined;
}
export function isKnownTeamTextKey(key?:string) {return !!key&&library.some(s=>s.key===key&&s.trustedTeam===true);}
export function textLibraryStatus() {
  const trusted=library.filter(s=>s.trustedTeam);
  return {count:trusted.length,cachedCount:library.length,unknownCount:library.length-trusted.length,sources:[...new Set(trusted.map(s=>s.source))],lastRefresh};
}
/** A URL cannot enumerate a remote typography library. Refresh only genuine keys already learned. */
export async function refreshKnownTextStyles() {
  const retained:LibraryTextStyle[]=[];let unavailable=0;
  for(let start=0;start<library.length;start+=6) {
    const checked=await Promise.all(library.slice(start,start+6).map(async saved=>{
      try {
        const actual=await withTimeout(figma.importStyleByKeyAsync(saved.key),'刷新团队文字样式',8000);
        if(!actual||actual.type!=='TEXT'||actual.key!==saved.key)throw new Error('文字样式已不存在');
        return {...definition(actual),key:saved.key,name:actual.name,source:saved.source,trustedTeam:saved.trustedTeam===true};
      }catch{unavailable++;return null;}
    }));
    retained.push(...checked.filter((s):s is NonNullable<typeof s>=>!!s));
  }
  library=serializableLibrary(retained);
  lastRefresh={at:new Date().toISOString(),unavailable,verified:library.length};
  await figma.clientStorage.setAsync(TEXT_LIBRARY_KEY,library);
  return textLibraryStatus();
}
function serializableLibrary(values:LibraryTextStyle[]) {
  return JSON.parse(JSON.stringify(values)).filter((s:LibraryTextStyle)=>s.fontName&&typeof s.fontName.family==='string'&&typeof s.fontName.style==='string'&&typeof s.fontSize==='number'&&s.lineHeight&&s.letterSpacing&&typeof s.textCase==='string'&&typeof s.textDecoration==='string'&&typeof s.paragraphIndent==='number'&&typeof s.paragraphSpacing==='number') as LibraryTextStyle[];
}
export function definition(s:TextStyle):TextDefinition {
  return {fontName:s.fontName,fontSize:s.fontSize,lineHeight:s.lineHeight,letterSpacing:s.letterSpacing,textCase:s.textCase,textDecoration:s.textDecoration,paragraphIndent:s.paragraphIndent,paragraphSpacing:s.paragraphSpacing,leadingTrim:s.leadingTrim};
}
function unitEqual(a:{unit:string;value?:number}|symbol,b:{unit:string;value?:number}) {
  return typeof a!=='symbol'&&a.unit===b.unit&&(a.unit==='AUTO'||Math.abs((a.value??0)-(b.value??0))<0.001);
}
export function matchesTextStyle(node:TextNode,issue:Issue,s:TextDefinition) {
  const start=issue.start!,end=issue.end!,font=node.getRangeFontName(start,end),size=node.getRangeFontSize(start,end);
  const indent=node.getRangeParagraphIndent?.(start,end)??node.paragraphIndent;
  const spacing=node.getRangeParagraphSpacing?.(start,end)??node.paragraphSpacing;
  return typeof font!=='symbol'&&font.family===s.fontName.family&&font.style===s.fontName.style&&typeof size==='number'&&Math.abs(size-s.fontSize)<0.001&&
    unitEqual(node.getRangeLineHeight(start,end),s.lineHeight)&&unitEqual(node.getRangeLetterSpacing(start,end),s.letterSpacing)&&
    node.getRangeTextCase(start,end)===s.textCase&&node.getRangeTextDecoration(start,end)===s.textDecoration&&
    indent===s.paragraphIndent&&spacing===s.paragraphSpacing&&
    (s.leadingTrim===undefined||node.leadingTrim===s.leadingTrim);
}
export async function rememberTextStyles(ids:Iterable<string>,includePublishedLocal=false,{confirmSource=includePublishedLocal}:{confirmSource?:boolean}={}) {
  const found=new Map(library.map(s=>[s.key,s]));
  const locals=includePublishedLocal?await withTimeout(figma.getLocalTextStylesAsync(),'读取源库文字样式',8000):[];
  const styles:TextStyle[]=[...locals];
  for(const id of new Set(ids))try {
    if(!id)continue;const s=await withTimeout(figma.getStyleByIdAsync(id),'读取团队文字样式');
    if(s?.type==='TEXT'&&s.remote)styles.push(s);
  }catch{/* A deleted/unavailable library style is not a usable reference. */}
  let added=0;
  const updated=new Set<string>();
  for(const style of styles)try {
    if(!style.key)continue;
    if(!style.remote&&await withTimeout(style.getPublishStatusAsync(),'读取样式发布状态',8000)==='UNPUBLISHED')continue;
    const previous=found.get(style.key);
    const trustedTeam=previous?.trustedTeam===true||(!style.remote&&confirmSource);
    found.set(style.key,{...definition(style),key:style.key,name:style.name,source:trustedTeam?(previous?.trustedTeam?previous.source:figma.root.name):'已引用样式（团队来源待确认）',trustedTeam});updated.add(style.key);
  }catch{/* Never label an unpublished or unreadable style as a team style. */}
  // Figma getters can return mixed symbols; clientStorage accepts plain serializable data only.
  library=serializableLibrary([...found.values()]);
  added=library.filter(s=>updated.has(s.key)).length;
  if(added)await figma.clientStorage.setAsync(TEXT_LIBRARY_KEY,library);
  return added;
}
export function libraryTextCandidates(issue:Issue,node:TextNode,local:readonly TextStyle[]):FixCandidate[] {
  const same=local.filter(s=>matchesTextStyle(node,issue,s));
  const result:FixCandidate[]=same.map(s=>({id:s.id,name:s.name,kind:'textStyle',...(s.key?{key:s.key}:{}),...(s.remote?{remote:true}:{}),...(isKnownTeamTextKey(s.key)?{trustedTeam:true,collection:library.find(t=>t.key===s.key)!.source}:{})}));
  for(const s of library)if(matchesTextStyle(node,issue,s)&&!result.some(c=>c.key===s.key))result.push({id:'library-style:'+s.key,name:s.name,kind:'textStyle',key:s.key,remote:true,...(s.trustedTeam?{trustedTeam:true,collection:s.source}:{})});
  return result;
}
export async function resolveTextCandidate(c:FixCandidate,node:TextNode,issue:Issue):Promise<TextStyle> {
  let style:BaseStyle|null;
  try {style=c.remote&&c.key?await withTimeout(figma.importStyleByKeyAsync(c.key),'导入团队文字样式'):await figma.getStyleByIdAsync(c.id);}
  catch {throw new Error('团队文字样式无法导入。请确认该样式已发布、当前账号可访问；回到库文件重新同步。');}
  if(!style||style.type!=='TEXT')throw new Error('文字样式已不存在');
  if(!matchesTextStyle(node,issue,style))throw new Error('团队文字样式已更新，与当前文字不再同值。请重新同步或手动选择样式。');
  return style;
}
