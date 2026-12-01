import { withTimeout } from './async';
export const COLOR_LIBRARY_KEY='zhuan-design-lint-color-library-v1';
interface PublishedPaint {key:string;name:string;paints:Paint[];source?:string;trustedTeam?:boolean}
let styles:PublishedPaint[]=[];
let lastRefresh:{at:string;unavailable:number;verified:number}|undefined;
export function setColorLibrary(value:unknown) {
  styles=Array.isArray(value)?value.filter(s=>s&&typeof s.key==='string'&&typeof s.name==='string'&&Array.isArray(s.paints)):[];
  lastRefresh=undefined;
}
export type PaintDefinition=Pick<PaintStyle,'id'|'key'|'name'|'paints'|'remote'>&{trustedTeam?:boolean;source?:string};
export function isKnownTeamPaintKey(key?:string) {return !!key&&styles.some(s=>s.key===key&&s.trustedTeam===true);}
export function colorLibraryStatus() {return {count:styles.filter(s=>s.trustedTeam).length,cachedCount:styles.length,lastRefresh};}
export function knownTeamPaints():PaintDefinition[] {
  return styles.map(s=>({...s,id:'library-paint:'+s.key,remote:true}));
}
/** Figma cannot enumerate remote paint styles. Learn real keys from styles already used in the scan. */
export async function rememberColorStyles(ids:Iterable<string>,includePublishedLocal=false,{confirmSource=includePublishedLocal}:{confirmSource?:boolean}={}) {
  const found=new Map(styles.map(s=>[s.key,s]));let changed=false;
  const locals=includePublishedLocal?await withTimeout(figma.getLocalPaintStylesAsync(),'读取已发布颜色样式'):[];
  const source:PaintStyle[]=[...locals];
  for(const id of new Set(ids))try {const s=await withTimeout(figma.getStyleByIdAsync(id),'读取团队颜色样式');if(s?.type==='PAINT'&&s.remote)source.push(s);}catch{}
  for(const s of source)try {
    if(s.key&&(s.remote||await withTimeout(s.getPublishStatusAsync(),'核对颜色样式发布状态',8000)!=='UNPUBLISHED')) {
      const previous=found.get(s.key),trustedTeam=previous?.trustedTeam===true||(!s.remote&&confirmSource);
      const saved=JSON.parse(JSON.stringify({key:s.key,name:s.name,paints:s.paints,trustedTeam,source:trustedTeam?(previous?.trustedTeam?previous.source:figma.root?.name??'已确认源库'):'已引用样式（团队来源待确认）'}));
      if(JSON.stringify(found.get(s.key))!==JSON.stringify(saved)){found.set(s.key,saved);changed=true;}
    }
  }catch{/* Unavailable styles are not a source of new associations. */}
  if(changed){styles=[...found.values()];await figma.clientStorage.setAsync(COLOR_LIBRARY_KEY,styles);}
}
/** Validate remembered style keys against today's published values; inaccessible keys stop being candidates. */
export async function refreshKnownColorStyles() {
  const retained:PublishedPaint[]=[];let unavailable=0;
  for(let start=0;start<styles.length;start+=6) {
    const checked=await Promise.all(styles.slice(start,start+6).map(async saved=>{
      try {
        const actual=await withTimeout(figma.importStyleByKeyAsync(saved.key),'刷新团队颜色样式',8000);
        if(!actual||actual.type!=='PAINT'||actual.key!==saved.key)throw new Error('颜色样式已不存在');
        return {...saved,name:actual.name,paints:[...actual.paints]};
      }catch{unavailable++;return null;}
    }));
    retained.push(...checked.filter((s):s is NonNullable<typeof s>=>!!s));
  }
  styles=JSON.parse(JSON.stringify(retained));
  lastRefresh={at:new Date().toISOString(),unavailable,verified:styles.length};
  await figma.clientStorage.setAsync(COLOR_LIBRARY_KEY,styles);
  return colorLibraryStatus();
}
export async function resolvePaintStyle(id:string,key?:string,remote=false) {
  try {
    const style=remote&&key?await withTimeout(figma.importStyleByKeyAsync(key),'导入团队颜色样式'):await withTimeout(figma.getStyleByIdAsync(id),'读取颜色样式');
    if(!style||style.type!=='PAINT')throw new Error('颜色样式已不存在');return style;
  }catch{throw new Error('团队颜色样式无法导入，请确认已发布且当前账号可访问');}
}
