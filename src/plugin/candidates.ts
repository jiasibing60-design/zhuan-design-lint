import { createCandidateContext, type CandidateContext } from './catalog';
import type { FixCandidate, Issue } from '../shared/types';
import { createSnapshotReader } from './snapshot';
import { libraryTextCandidates } from './typography';
import { isKnownTeamPaintKey } from './color-library';

const round = (v: number) => Math.round(v*10000)/10000;
export const COLOR_EPSILON=0.0001;
export function resolvedColor(value:unknown):RGBA|undefined {
  if(!value||typeof value!=='object'||!('r'in value)||!('g'in value)||!('b'in value))return undefined;
  const c={r:Number(value.r),g:Number(value.g),b:Number(value.b),a:'a'in value?Number(value.a):1};
  return Object.values(c).every(v=>Number.isFinite(v)&&v>=0&&v<=1)?c:undefined;
}
export function equalColor(a:RGBA,b:RGBA) {return Math.max(Math.abs(a.r-b.r),Math.abs(a.g-b.g),Math.abs(a.b-b.b),Math.abs(a.a-b.a))<=COLOR_EPSILON;}

export const comparablePaints = (items: readonly Paint[]) => items.map(p => p.type === 'SOLID' ? { type:p.type,color:{ r:round(p.color.r),g:round(p.color.g),b:round(p.color.b) },opacity:round(p.opacity ?? 1),visible:p.visible !== false,blendMode:p.blendMode ?? 'NORMAL' } : p);
/** RGB Euclidean similarity, with 100 meaning an exact RGB match. */
export function colorSimilarity(a:RGB,b:RGB) {
  return Math.max(0,100*(1-Math.hypot(a.r-b.r,a.g-b.g,a.b-b.b)/Math.sqrt(3)));
}
export const TEAM_COLOR_SIMILARITY=95;
export function colorMatch(value:VariableValue,paint:SolidPaint,trustedTeam=false) {
  const target=resolvedColor(value);if(!target||Math.abs(target.a-(paint.opacity??1))>COLOR_EPSILON)return undefined;
  const similarity=colorSimilarity(target,paint.color);
  const exact=Math.max(Math.abs(target.r-paint.color.r),Math.abs(target.g-paint.color.g),Math.abs(target.b-paint.color.b))<=COLOR_EPSILON;
  return exact?100:trustedTeam&&similarity>=TEAM_COLOR_SIMILARITY?similarity:undefined;
}
export function paintMatch(current:readonly Paint[],target:readonly Paint[],trustedTeam:boolean,paintIndex?:number) {
  if(JSON.stringify(comparablePaints(current))===JSON.stringify(comparablePaints(target)))return 100;
  if(!trustedTeam||current.length!==target.length)return undefined;
  const scores:number[]=[];
  for(let i=0;i<current.length;i++) {
    const from=current[i],to=target[i];
    if(paintIndex!==undefined&&i!==paintIndex) {if(JSON.stringify(comparablePaints([from]))!==JSON.stringify(comparablePaints([to])))return undefined;continue;}
    if(from.type!=='SOLID'||to.type!=='SOLID') {
      if(JSON.stringify(comparablePaints([from]))!==JSON.stringify(comparablePaints([to])))return undefined;
      continue;
    }
    if((from.visible!==false)!==(to.visible!==false)||(from.blendMode??'NORMAL')!==(to.blendMode??'NORMAL'))return undefined;
    const score=colorMatch({...to.color,a:to.opacity??1},from,true);
    if(score===undefined)return undefined;scores.push(score);
  }
  return scores.length?Math.min(...scores):undefined;
}
export async function findCandidates(issue:Issue,node:SceneNode,context:CandidateContext=createCandidateContext()):Promise<FixCandidate[]> {
  if(issue.rule==='missing-text-style'&&node.type==='TEXT')return libraryTextCandidates(issue,node,await context.texts());
  if(!['missing-color-binding','color-outside-spec'].includes(issue.rule))return [];
  const p=issue.start!==undefined&&node.type==='TEXT'?node.getRangeFills(issue.start,issue.end!):issue.field==='strokes'&&'strokes'in node?node.strokes:'fills'in node?node.fills:[];
  if(typeof p==='symbol')return [];
  const result:FixCandidate[]=[];
  for(const style of await context.paints()) {
    const trustedTeam=isKnownTeamPaintKey(style.key);
    const similarity=paintMatch(p,style.paints,trustedTeam,issue.paintIndex);
    if(similarity!==undefined)result.push({id:style.id,name:style.name,kind:'paintStyle',similarity,trustedTeam,...(style.key?{key:style.key}:{}),...(style.remote?{remote:true,collection:trustedTeam?'ZHUAN Design':undefined}:{})});
  }
  const paint=p[issue.paintIndex!];
  if(paint?.type!=='SOLID')return result;
  const vars=await context.variables();
  for(const v of vars)try {
    const collection=v.variableCollectionId?await context.collection(v.variableCollectionId):null;
    const trustedTeam=collection?await context.teamCollection(collection):false;
    const colorValue=resolvedColor(v.resolveForConsumer(node).value);
    const similarity=colorValue?colorMatch(colorValue,paint,trustedTeam):undefined;
    if(similarity!==undefined)result.push({id:v.id,name:v.name,kind:'colorVariable',similarity,trustedTeam,colorValue,...(v.key?{key:v.key}:{}),...(v.remote?{remote:true}:{}),...(trustedTeam?{collection:collection!.name}:{})});
  }catch {/* Unresolvable variables aren't repair candidates. */}
  try {
    const descriptors=await context.descriptors();
    const remote=await Promise.all(descriptors.filter(v=>v.resolvedType==='COLOR'&&!vars.some(local=>local.key===v.key)).map(async d=>{
      const variable=await context.imported(d.key);if(!variable)return null;
      try {
        const colorValue=resolvedColor(variable.resolveForConsumer(node).value);
        const similarity=colorValue?colorMatch(colorValue,paint,true):undefined;
        return similarity===undefined?null:{id:variable.id,name:d.name,collection:d.collection,kind:'colorVariable' as const,key:d.key,remote:true,trustedTeam:true,similarity,colorValue};
      }catch{return null;}
    }));
    result.push(...remote.filter((v):v is NonNullable<typeof v>=>!!v));
  }catch {/* A library permission failure shouldn't block local matching. */}
  return result.filter((c,i)=>result.findIndex(v=>v.kind===c.kind&&(v.key&&c.key?v.key===c.key:v.id===c.id))===i);
}

/** Keep the compatibility entry point on the same preparation, verification and recovery path. */
export async function applyCandidate(issue:Issue,node:SceneNode,candidate:FixCandidate) {
  const {prepareRepair,captureRepairState,verifyRepair,repairGuard}=await import('./repairs');
  const option={id:'candidate:'+candidate.id,label:candidate.name,detail:'',action:{kind:'candidate' as const,candidate}};
  const guard=await repairGuard(node),execute=await prepareRepair(issue,node,option);
  if(await repairGuard(node)!==guard)throw new Error('准备修复时图层已变化，请重新检查');
  const restore=await captureRepairState(issue,node,option);
  try {await execute();await verifyRepair(issue,node,option);}
  catch(error) {
    const message=error instanceof Error?error.message:String(error);
    try {await restore();if(await repairGuard(node)!==guard)throw new Error('恢复读回不符');}
    catch {throw new Error(message+'；恢复未能确认，请使用 Figma 撤销');}
    throw new Error(message+'；已恢复该项修改前的属性');
  }
}

export { createSnapshotReader };
