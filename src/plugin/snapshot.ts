import { isSpecCollection } from '../shared/spec';
import type { NodeSnapshot, PaintSnapshot, RadiusRole, ResolvedBinding } from '../shared/types';
import { createCandidateContext, reportTeamColorResolution,type CandidateContext } from './catalog';
import { isKnownTeamPaintKey,knownTeamPaints } from './color-library';
import { withTimeout } from './async';

interface TeamPalette {variables:Variable[];expected:number;complete:boolean;unavailable:number}
let sharedColorContext:{api:PluginAPI;root:DocumentNode;at:number;context:CandidateContext;palette?:Promise<TeamPalette>}|undefined;
export function invalidateSnapshotLibraryCache() {sharedColorContext=undefined;}
function snapshotColorContext() {
  const now=Date.now();
  if(!sharedColorContext||sharedColorContext.api!==figma||sharedColorContext.root!==figma.root||now-sharedColorContext.at>30000) sharedColorContext={api:figma,root:figma.root,at:now,context:createCandidateContext()};
  return sharedColorContext;
}

const detailTypes = new Set(['TEXT','VECTOR','BOOLEAN_OPERATION','STAR','POLYGON','ELLIPSE','LINE']);
const cornerFields = ['topLeftRadius','topRightRadius','bottomRightRadius','bottomLeftRadius'] as const;
const namedRadiusRoles: readonly [RadiusRole,RegExp][] = [
  ['sheet',/^(底部弹层|底部弹窗|底部抽屉|半层弹窗|半层抽屉|半层|抽屉|bottom[ -]sheet|drawer)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['listCard',/^(列表卡片|list[ -]card)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['dialog',/^(中心弹窗|居中弹窗|模态弹窗|dialog)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['toast',/^(全局提示|轻提示|toast)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['tag',/^(标签|选项|tag|option)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['button',/^(按钮|button)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['module',/^(模块|module)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
  ['image',/^(独立图片|图片|image)(?=$|\s*[/／_：:｜|-]|\s+\d+$)/i],
];
const componentTypes = new Set(['COMPONENT','COMPONENT_SET','INSTANCE']);

function sitsAtCorner(child: {x:number;y:number;width:number;height:number}, parent: {width:number;height:number}) {
  const tolerance = 0.01;
  const horizontal = child.x <= tolerance || child.x + child.width >= parent.width - tolerance;
  const vertical = child.y <= tolerance || child.y + child.height >= parent.height - tolerance;
  return horizontal && vertical;
}
function exceedsBounds(child: {x:number;y:number;width:number;height:number}, parent: {width:number;height:number}) {
  const tolerance = 0.01;
  return child.x < -tolerance || child.y < -tolerance || child.x + child.width > parent.width + tolerance || child.y + child.height > parent.height + tolerance;
}
export function readRadiusContext(node: SceneNode): NonNullable<NodeSnapshot['radiusContext']> {
  const result: NonNullable<NodeSnapshot['radiusContext']> = { width:node.width,height:node.height };
  for (let ancestor: BaseNode | null = node; ancestor && ancestor.type !== 'DOCUMENT'; ancestor = ancestor.parent) {
    if (componentTypes.has(ancestor.type)) return { ...result,protection:'component' };
  }
  const namedRole = namedRadiusRoles.find(([, pattern]) => pattern.test(node.name.trim()))?.[0];
  const fills = 'fills' in node ? node.fills : undefined;
  const paints = fills && typeof fills !== 'symbol' ? fills.filter(paint => paint.visible !== false && paint.opacity !== 0) : [];
  const children = 'children' in node ? node.children.filter(child => child.visible) : [];
  const standaloneImage = (node.type === 'RECTANGLE' || node.type === 'FRAME') && node.visible !== false && node.opacity !== 0 && !children.length && paints.length === 1 && paints[0].type === 'IMAGE';
  const role = namedRole ?? (standaloneImage ? 'image' : undefined);
  const parent = node.parent;
  const nestedSurface = role && ['image','module','listCard'].includes(role) && parent && 'topLeftRadius' in parent && cornerFields.some(field => parent[field] > 0);
  const parentBoundary = parent && 'width' in parent && (sitsAtCorner(node,parent) || ('clipsContent' in parent && parent.clipsContent && exceedsBounds(node,parent)));
  const clippedChildren = 'clipsContent' in node && node.clipsContent && children.some(child => sitsAtCorner(child,node) || exceedsBounds(child,node));
  const mask = ('isMask' in node && node.isMask) || parent && 'children' in parent && parent.children.some(child => child.visible && 'isMask' in child && child.isMask);
  const protection = nestedSurface || parentBoundary || clippedChildren || mask ? 'boundary' : undefined;
  return { ...result,role,protection };
}
function touchTarget(node: SceneNode) {
  return 'reactions' in node && node.reactions.some(r => (r.trigger?.type === 'ON_CLICK' || r.trigger?.type === 'ON_PRESS') && (!!r.action || !!r.actions?.length));
}
export function createSnapshotReader({colorContext}:{colorContext?:CandidateContext}={}) {
  const variables = new Map<string,Promise<Variable | null>>();
  const collections = new Map<string,Promise<VariableCollection | null>>();
  const styles = new Map<string,Promise<boolean>>();
  let shared:ReturnType<typeof snapshotColorContext>|undefined,context:CandidateContext|undefined=colorContext;
  const libraryContext=()=>{if(!context){shared=snapshotColorContext();context=shared.context;palette=shared.palette;}return context;};
  let palette:Promise<TeamPalette>|undefined;
  async function teamVariables() {
    const context=libraryContext();
    if(!palette) {
    palette=(async()=>{
      const result:Variable[]=[];
      const local=await context.variables().catch(()=>[]);
      for(const v of local)try {if(await context.teamCollection(await context.collection(v.variableCollectionId)))result.push(v);}catch{}
      const descriptors=(await context.descriptors()).filter(v=>v.resolvedType==='COLOR');
      const remote=descriptors.filter(v=>!result.some(l=>l.key===v.key));
      const batch=await Promise.all(remote.map(v=>context.imported(v.key)));
      result.push(...batch.filter((v):v is Variable=>!!v));
      const unavailable=batch.filter(v=>!v).length;
      const expected=new Set([...result.map(v=>v.key),...descriptors.map(v=>v.key)]).size;
      return {variables:result,expected,unavailable,complete:unavailable===0&&await context.paletteComplete()};
    })();
    if(shared)shared.palette=palette;
    }
    return palette;
  }
  // Reuse imported objects between batch guards; resolveForConsumer still reads the current node mode.
  function colorEqual(value:unknown,p:SolidPaint) {
    if(!value||typeof value!=='object'||!('r'in value)||!('g'in value)||!('b'in value))return false;
    return Math.abs(Number(value.r)-p.color.r)<0.0001&&Math.abs(Number(value.g)-p.color.g)<0.0001&&Math.abs(Number(value.b)-p.color.b)<0.0001&&Math.abs(Number('a'in value?value.a:1)-(p.opacity??1))<0.0001;
  }
  async function teamPalette(p:SolidPaint,node:SceneNode) {
    const palette=await teamVariables().catch(()=>({variables:[],expected:0,complete:false,unavailable:0}));
    const vars=palette.variables;
    const values=vars.flatMap(v=>{try{const value=v.resolveForConsumer(node).value;return value&&typeof value==='object'&&'r'in value&&'g'in value&&'b'in value?[value]:[];}catch{return [];}});
    const unavailable=palette.unavailable+vars.length-values.length;
    reportTeamColorResolution(palette.expected,values.length,unavailable);
    const match=values.some(value=>colorEqual(value,p))||knownTeamPaints().some(s=>s.trustedTeam&&s.paints.length===1&&s.paints[0].type==='SOLID'&&colorEqual({...s.paints[0].color,a:s.paints[0].opacity??1},p));
    return {teamMatch:match,teamPaletteAvailable:palette.complete&&unavailable===0&&values.length>0};
  }
  async function teamStyle(id:string|undefined) {
    if(!id)return false;
    if(!styles.has(id))styles.set(id,(async()=>{try{const style=await withTimeout(figma.getStyleByIdAsync(id),'核对颜色样式来源',8000);return style?.type==='PAINT'&&isKnownTeamPaintKey(style.key);}catch{return false;}})());
    return styles.get(id)!;
  }
  async function binding(alias: VariableAlias | undefined, node: SceneNode): Promise<ResolvedBinding | undefined> {
    if (!alias) return undefined;
    try {
      if (!variables.has(alias.id)) variables.set(alias.id,figma.variables.getVariableByIdAsync(alias.id));
      const v = await variables.get(alias.id)!;
      if (!v) throw new Error('Variable missing');
      if (!collections.has(v.variableCollectionId)) collections.set(v.variableCollectionId,figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId));
      const collection = await collections.get(v.variableCollectionId)!;
      const context=libraryContext();
      const teamColor=v.resolvedType==='COLOR'&&await context.teamCollection(collection);
      const library=collection?await context.collectionInfo(collection.key):undefined;
      return { id:v.id,name:v.name,collection:collection?.name ?? '',verifiedCollection:teamColor||!!collection&&!collection.remote&&isSpecCollection(collection.name),teamColor,libraryName:library?.libraryName,value:v.resolveForConsumer(node).value };
    } catch { return { id:alias.id,name:alias.id,collection:'',verifiedCollection:false,unavailable:true }; }
  }
  async function paints(items: readonly Paint[] | symbol, node: SceneNode, styleId?:string): Promise<PaintSnapshot[]> {
    if (typeof items === 'symbol') return [];
    const verifiedStyle=await teamStyle(styleId);
    return Promise.all(items.map(async p => {
      const resolved=p.type==='SOLID'?await binding(p.boundVariables?.color,node):undefined;
      const associated=verifiedStyle||resolved?.teamColor===true&&!resolved.unavailable;
      const palette=p.type==='SOLID'&&!associated?await teamPalette(p,node):undefined;
      return {type:p.type,visible:p.visible,opacity:p.opacity,...(verifiedStyle?{teamStyle:true}:{}),
        ...(p.type==='SOLID'?{color:p.color,binding:resolved,...(associated?{teamMatch:true}:palette)}:{})};
    }));
  }
  return async (node: SceneNode): Promise<NodeSnapshot> => {
    const ancestors: string[] = [];
    for (let p: BaseNode | null = node.parent; p && p.type !== 'DOCUMENT'; p = p.parent) ancestors.unshift(p.name);
    const snapshot: NodeSnapshot = { id:node.id,name:node.name,type:node.type,path:[...ancestors,node.name].join(' / ') };
    if ('fills' in node && node.type !== 'TEXT') {
      snapshot.fillStyleId = typeof node.fillStyleId === 'string' ? node.fillStyleId : '';
      snapshot.fills = await paints(node.fills,node,snapshot.fillStyleId);
    }
    if ('strokes' in node) {
      snapshot.strokeStyleId = typeof node.strokeStyleId === 'string' ? node.strokeStyleId : '';
      snapshot.strokes = await paints(node.strokes,node,snapshot.strokeStyleId);
    }
    if (node.type === 'TEXT' && node.characters.length) {
      const runs = node.getStyledTextSegments(['textStyleId','fontName','fontSize','fills','fillStyleId','lineHeight','letterSpacing','textCase','textDecoration','paragraphIndent','paragraphSpacing']);
      snapshot.runs = await Promise.all(runs.map(async run => ({ start:run.start,end:run.end,text:run.characters,styleId:run.textStyleId,font:run.fontName,size:run.fontSize,lineHeight:run.lineHeight,fills:await paints(run.fills,node,run.fillStyleId),fillStyleId:run.fillStyleId })));
    }
    if (touchTarget(node)) snapshot.touch = { width:node.width,height:node.height };
    if ('layoutMode' in node && (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL')) {
      const children = node.children.filter(c => c.visible && (!('layoutPositioning' in c) || c.layoutPositioning !== 'ABSOLUTE'));
      const step = children.length > 0 && children.every(c => detailTypes.has(c.type)) ? 4 : 8;
      const fields = ['paddingTop','paddingRight','paddingBottom','paddingLeft'] as const;
      const labels = ['上内边距','右内边距','下内边距','左内边距'];
      const spacing: NonNullable<NodeSnapshot['layout']>['spacing'] = fields.map((field,i) => ({field,label:labels[i],value:node[field],step}));
      if (children.length > 1 && node.primaryAxisAlignItems !== 'SPACE_BETWEEN') spacing.push({field:'itemSpacing',label:'子项间距',value:node.itemSpacing,step});
      if (node.layoutWrap === 'WRAP' && node.counterAxisAlignContent !== 'SPACE_BETWEEN' && node.counterAxisSpacing !== null) spacing.push({field:'counterAxisSpacing',label:'换行间距',value:node.counterAxisSpacing,step});
      const adjacentTargets = children.some((c,i) => i > 0 && touchTarget(c) && touchTarget(children[i-1]));
      snapshot.layout = { spacing, ...(adjacentTargets && node.layoutWrap !== 'WRAP' && node.primaryAxisAlignItems !== 'SPACE_BETWEEN' ? {touchGap:node.itemSpacing} : {}) };
    }
    if ('topLeftRadius' in node) {
      const labels = ['左上圆角','右上圆角','右下圆角','左下圆角'];
      snapshot.corners = await Promise.all(cornerFields.map(async (field,i) => ({ field,label:labels[i],value:node[field],binding:await binding(node.boundVariables?.[field],node) })));
      snapshot.radiusContext = readRadiusContext(node);
    }
    return snapshot;
  };
}
