import { createCandidateContext, type CandidateContext } from './catalog';
import { SEMANTICS, TYPOGRAPHY_SPEC, tokenName } from '../shared/spec';
import type { Issue, NodeSnapshot, RepairItem, RepairOption, Settings } from '../shared/types';
import { findCandidates, comparablePaints, colorMatch, paintMatch, resolvedColor, equalColor, COLOR_EPSILON } from './candidates';
import { contextualRadius, hex, isNeutralBodyPaint, sameFontStyle, targetLineHeight, textSizes } from './rules';
import { readRadiusContext } from './snapshot';
import { resolveTextCandidate, matchesTextStyle, definition, type TextDefinition } from './typography';
import { preferredCandidates } from './preference';
import { resolvePaintStyle } from './color-library';
import { withTimeout } from './async';

export function repairTarget(issue:Issue) {
  const property=issue.category==='text' ? issue.rule==='missing-text-style'?'textStyle':issue.rule==='font-size-outside-spec'?'fontSize':issue.rule==='line-height-outside-spec'?'lineHeight':'font' : issue.field;
  return [issue.nodeId,property,issue.start??'',issue.end??'',issue.paintIndex??''].join(':');
}
export async function repairItem(issue:Issue, node:SceneNode, snapshot:NodeSnapshot, settings:Settings,context:CandidateContext=createCandidateContext()):Promise<RepairItem> {
  let options:RepairOption[]=[];
  let note='';
  if(issue.category==='layout') {
    const spacing=snapshot.layout?.spacing.find(s=>s.field===issue.field);
    if(issue.rule==='layout-spacing-outside-spec'&&spacing) {
      const step=spacing.step*settings.dpScale;
      const values=nearestSteps(spacing.value,step,true);
      return {issue,options:values.map(value=>({id:'spacing:'+value,label:String(value),detail:spacing.label+' · '+spacing.step+'dp 基线',action:{kind:'spacing',value},recommended:value===nearestUp(values,spacing.value),automatic:value===nearestUp(values,spacing.value)})),note:'按规范基线规整当前间距；等距离时取较大值，保留非零间距。',target:repairTarget(issue)};
    }
    return {issue,options:[],note:'触控区域、模块尺寸与组件用途需要人工确认。',target:repairTarget(issue)};
  }
  const run=snapshot.runs?.find(r=>r.start<=issue.start!&&r.end>=issue.end!);
  const nearest=(values:number[],current:number) => Math.min(...values.map(v=>Math.abs(v-current)));
  if (issue.rule==='text-neutral-color-outside-spec') return {issue,options:[],note:'请先确认文字用途，再在 Figma 中选用 C1、C2 或 C3。',target:repairTarget(issue)};
  if (issue.rule==='missing-text-style' || issue.rule==='missing-color-binding' || issue.rule==='color-outside-spec') {
    const candidates=await findCandidates(issue,node,context);
    const preferred=preferredCandidates(issue,candidates);
    const bodyPaint=issue.rule==='missing-color-binding'&&run?.fills[issue.paintIndex!];
    const neutral=!!bodyPaint&&settings.checkSpec&&isNeutralBodyPaint(bodyPaint,run);
    const neutralMatch=neutral&&bodyPaint.color&&TYPOGRAPHY_SPEC.textColors.some(t=>t.hex===hex(bodyPaint.color!));
    options=candidates.map(c=>({ id:'candidate:'+c.id,label:c.name,detail:c.kind==='textStyle'?(c.trustedTeam?'关联团队文字样式，保留字号、字重与行高':'关联文件内文字样式'):((c.similarity??100)<100?'相似度 '+c.similarity!.toFixed(1)+'% · 规整颜色并':'')+(c.kind==='paintStyle'?'关联颜色样式':'关联颜色变量'),action:{kind:'candidate',candidate:c},automatic:preferred.length===1&&preferred[0].id===c.id&&(!neutral||!!neutralMatch&&(c.similarity??100)===100) }));
    if (!options.length) note=issue.category==='text'?'未读取到匹配的团队文字样式。请在本页先应用一次团队文字样式，或到库源文件同步。':'团队库中没有当前颜色的同值目标，需选择正确的颜色用途。';
    else if (options.some(option=>option.automatic)) note='已匹配唯一目标，可直接关联。';
    else note='确认样式或颜色用途后选择目标。';
  }
  if (issue.category==='text'&&run) {
    if (issue.rule==='font-size-outside-spec') {
      const values=textSizes(run,settings.scale);
      const distance=nearest(values,run.size);
      options=values.map(value=>({id:'size:'+value,label:String(value),detail:`规范字号 · 标尺 × ${settings.scale}`,action:{kind:'fontSize',value},recommended:Math.abs(value-run.size)===distance}));
      note='先确认文字用途再选择字号。应用会解除当前字号变量关联，可能改变换行。';
    } else if(issue.rule==='line-height-outside-spec') {
      const lineHeight=targetLineHeight(run,settings.scale);
      if(lineHeight) {
        const label=`${lineHeight.value}${lineHeight.unit==='PERCENT'?'%':' px'}`;
        options=[{id:'lineHeight:'+label,label,detail:`${run.size} px 字号的规范行高`,action:{kind:'lineHeight',...lineHeight},recommended:true,automatic:true}];
      }
      note='按当前字号应用对应行高；会解除该区间的行高变量关联。';
    } else if (['font-family-outside-spec','font-weight-outside-spec','price-font-style'].includes(issue.rule)) {
      const {family,weights,price}=TYPOGRAPHY_SPEC;
      const fonts=await figma.listAvailableFontsAsync();
      const targets=fonts.map(f=>f.fontName).filter(f=>issue.rule==='price-font-style'
        ? f.family===price.family&&sameFontStyle(f.style,price.style)
        : f.family===family&&weights.some(weight=>sameFontStyle(f.style,weight)));
      const unique=targets.filter((f,i)=>targets.findIndex(j=>j.family===f.family&&j.style===f.style)===i);
      options=unique.map(font=>({id:'font:'+font.family+':'+font.style,label:font.family+' '+font.style,detail:'仅修改当前文字区间的字体与字形',action:{kind:'font',font},recommended:font.style===run.font.style,automatic:issue.rule==='price-font-style'&&unique.length===1}));
      note=options.length?'会解除该区间的字体、字形和字重变量关联。':'目标字体在当前环境不可用，请先安装字体再试。';
    }
  } else if (issue.category==='radius') {
    const corner=snapshot.corners?.find(c=>c.field===issue.field);
    const value=contextualRadius(snapshot,issue.field,settings.scale);
    if (issue.rule==='radius-outside-spec' && corner && !corner.binding && !snapshot.radiusContext?.protection && value!==undefined) {
      options=[{id:'radius:'+value,label:String(value),detail:'按已识别的用途修改'+corner.label,action:{kind:'radius',value},recommended:true}];
      note='请确认用途后应用，其他角保持原值。';
    } else if (corner?.binding) note='请在 Figma 核对圆角变量与图层用途。';
    else note='请在 Figma 确认图层用途与组合边界，再调整圆角。';
  } else if (['fill','stroke'].includes(issue.category)) {
    const paint=(issue.start!==undefined?run?.fills:issue.field==='strokes'?snapshot.strokes:snapshot.fills)?.[issue.paintIndex!];
    const supported=['missing-color-binding','color-outside-spec','token-value-mismatch','prefer-semantic-color','semantic-color-context','unknown-color-token','unresolved-color-variable'];
    if (paint?.type==='SOLID' && supported.includes(issue.rule)&&!options.length) {
      const tokens=SEMANTICS.filter(t=>issue.start!==undefined?!/^(背景|边框|蒙层)\//.test(t.name):issue.category==='stroke'?!/^(文字|背景|蒙层)\//.test(t.name):true);
      const vars=await context.variables();
      const descriptors=await context.descriptors();
      for(const token of tokens) {
        let targets=0;
        const localKeys=new Set<string>();
        for(const variable of vars.filter(v=>tokenName(v.name)===token.name))try {
          const collection=await context.collection(variable.variableCollectionId);
          if(!await context.teamCollection(collection))continue;
          const value=resolvedColor(variable.resolveForConsumer(node).value);if(!value)continue;
          localKeys.add(variable.key);targets++;
          options.push({id:'variable:'+variable.id,label:token.name+' · '+hex(value)+' / '+Math.round(value.a*100)+'%',detail:'绑定真实团队变量，以当前模式色值为准',action:{kind:'candidate',candidate:{id:variable.id,key:variable.key,name:token.name,kind:'colorVariable',collection:collection?.name,trustedTeam:true,colorValue:value,...(variable.remote?{remote:true}:{})}},recommended:!!paint.color&&colorMatch(value,paint as SolidPaint)===100});
        }catch{/* A team target without a consumer value isn't offered. */}
        for(const descriptor of descriptors.filter(v=>v.resolvedType==='COLOR'&&tokenName(v.name)===token.name&&!localKeys.has(v.key)))try {
          const variable=await context.imported(descriptor.key);if(!variable)continue;
          const value=resolvedColor(variable.resolveForConsumer(node).value);if(!value)continue;targets++;
          options.push({id:'variable:library:'+descriptor.key,label:token.name+' · '+hex(value)+' / '+Math.round(value.a*100)+'%',detail:'导入并绑定真实团队变量，以当前模式色值为准',action:{kind:'candidate',candidate:{id:variable.id,name:token.name,kind:'colorVariable',key:descriptor.key,remote:true,trustedTeam:true,collection:descriptor.collection,colorValue:value}},recommended:!!paint.color&&colorMatch(value,paint as SolidPaint)===100});
        }catch{/* Unavailable modes don't yield misleading static candidates. */}
        if(!targets)options.push({id:'color:'+token.name,label:token.name+' · '+token.hex+' / '+token.alpha*100+'%',detail:'应用规范数值；解除当前颜色样式 / 变量关联',action:{kind:'color',hex:token.hex,alpha:token.alpha,token:token.name},recommended:!!paint.color&&hex(paint.color)===token.hex});
      }
      note='请选择颜色用途。变量候选会建立真实关联；数值候选会解除当前关联。多层填充只替换对应颜色，保留其他层。';
    }
  }
  return {issue,options:options.filter((o,i)=>options.findIndex(v=>v.id===o.id)===i),note:note||'选择修复目标后预览并应用，可通过 Figma 撤销恢复。',target:repairTarget(issue)};
}

/** Deterministic upward tie avoids leaving every odd value waiting for a manual choice. */
export function nearestUp(values:number[],current:number) {return [...values].sort((a,b)=>Math.abs(a-current)-Math.abs(b-current)||b-a)[0];}
function nearestSteps(current:number,step:number,positive:boolean) {
  const lower=Math.floor(current/step)*step,upper=Math.ceil(current/step)*step;
  return [...new Set([lower,upper].map(v=>positive&&current!==0?Math.max(step,v):v))];
}

function currentPaints(issue:Issue,node:SceneNode):readonly Paint[] {
  const paints=issue.start!==undefined&&node.type==='TEXT'?node.getRangeFills(issue.start,issue.end!):issue.field==='strokes'&&'strokes'in node?node.strokes:'fills'in node?node.fills:[];
  if(typeof paints==='symbol')throw new Error('填充区间已变化，请重新预览');
  return paints;
}
function assignPaints(issue:Issue,node:SceneNode,paints:Paint[]) {
  if(issue.start!==undefined&&node.type==='TEXT')node.setRangeFills(issue.start,issue.end!,paints);
  else if(issue.field==='strokes'&&'strokes'in node)node.strokes=paints;
  else if('fills'in node)node.fills=paints;
  else throw new Error('图层不支持颜色修改');
}
type RepairExpectation=
  | {kind:'textStyle';id:string;key?:string;style:TextDefinition}
  | {kind:'paintStyle';id:string;key?:string;paints:readonly Paint[]}
  | {kind:'colorVariable';id:string;key?:string;value:RGBA};
const prepared=new WeakMap<RepairOption,{node:SceneNode;expected:RepairExpectation}>();
function assertIdentity(candidate:{id:string;key?:string;remote?:boolean},target:{id:string;key:string},label:string) {
  if(candidate.key&&target.key!==candidate.key)throw new Error(label+'返回了不同的库 key，已停止修改');
  if(!candidate.remote&&!candidate.id.startsWith('library:')&&!candidate.id.startsWith('library-style:')&&!candidate.id.startsWith('library-paint:')&&candidate.id!==target.id)throw new Error(label+'返回了不同的 id，已停止修改');
}
/** Resolve/import/load everything before touching layer attributes. */
export async function prepareRepair(issue:Issue,node:SceneNode,option:RepairOption,context:CandidateContext=createCandidateContext()):Promise<()=>Promise<void>> {
  const action=option.action;
  if(action.kind==='autoLayout')throw new Error('自动布局转换需单独预览与应用');
  if(issue.start!==undefined&&node.type==='TEXT'&&['fill','stroke'].includes(issue.category))await loadRangeFonts(node,issue);
  if(action.kind==='candidate') {
    const c=action.candidate;
    if(c.kind==='textStyle') {
      if(node.type!=='TEXT')throw new Error('目标图层不是文字');
      const font=node.getRangeFontName(issue.start!,issue.end!);
      if(typeof font==='symbol')throw new Error('字体区间已变化');
      await figma.loadFontAsync(font);
      const style=await resolveTextCandidate(c,node,issue);assertIdentity(c,style,'文字样式');
      await figma.loadFontAsync(style.fontName);
      prepared.set(option,{node,expected:{kind:'textStyle',id:style.id,key:c.key,style:JSON.parse(JSON.stringify(definition(style)))}});
      return ()=>node.setRangeTextStyleIdAsync(issue.start!,issue.end!,style.id);
    }
    if(c.kind==='paintStyle') {
      const fresh=await findCandidates(issue,node,context);
      if(!fresh.some(v=>v.kind===c.kind&&(c.key?v.key===c.key:v.id===c.id)))throw new Error('样式颜色已变化，请重新预览');
      const style=await resolvePaintStyle(c.id,c.key,c.remote);assertIdentity(c,style,'颜色样式');
      const paints=currentPaints(issue,node);
      const same=JSON.stringify(comparablePaints(paints))===JSON.stringify(comparablePaints(style.paints));
      if(!same&&!c.trustedTeam)throw new Error('颜色样式与当前填充不再同值');
      // Imported values, rather than the serialized preview, remain the source of truth.
      if(!same&&paintMatch(paints,style.paints,!!c.trustedTeam,issue.paintIndex)===undefined)throw new Error('团队颜色样式已更新，超出 95% 相似范围');
      prepared.set(option,{node,expected:{kind:'paintStyle',id:style.id,key:c.key,paints:JSON.parse(JSON.stringify(style.paints))}});
      return ()=>issue.start!==undefined&&node.type==='TEXT'?node.setRangeFillStyleIdAsync(issue.start,issue.end!,style.id):issue.field==='strokes'&&'setStrokeStyleIdAsync'in node?node.setStrokeStyleIdAsync(style.id):'setFillStyleIdAsync'in node?node.setFillStyleIdAsync(style.id):Promise.reject(new Error('图层不支持颜色样式'));
    }
    const variable=c.remote&&c.key?await withTimeout(figma.variables.importVariableByKeyAsync(c.key),'导入颜色变量',8000):await withTimeout(figma.variables.getVariableByIdAsync(c.id),'读取颜色变量',8000);
    if(!variable)throw new Error('变量已不存在');assertIdentity(c,variable,'颜色变量');
    const value=resolvedColor(variable.resolveForConsumer(node).value);
    if(variable.resolvedType!=='COLOR'||!value)throw new Error('无法读取当前模式的有效颜色变量');
    const paint=currentPaints(issue,node)[issue.paintIndex!];
    if(!paint||paint.type!=='SOLID')throw new Error('目标颜色不再存在');
    if(c.colorValue&&!equalColor(value,c.colorValue))throw new Error('团队变量在预览后已更新或模式已切换，请重新检查');
    if(option.id.startsWith('candidate:')) {
      if(colorMatch(value,paint,c.trustedTeam)===undefined)throw new Error('候选当前值已变化，超出同值或团队 95% 相似范围，请重新预览');
    } else if(!c.trustedTeam&&!c.colorValue) {
      const token=SEMANTICS.find(t=>t.name===tokenName(variable.name));
      if(!token||hex(value)!==token.hex||Math.abs(value.a-token.alpha)>COLOR_EPSILON)throw new Error('非团队变量当前值无法与规范核对，请重新检查');
    }
    const target={...value};
    prepared.set(option,{node,expected:{kind:'colorVariable',id:variable.id,key:c.key,value:target}});
    return async()=>{
      const paints=[...currentPaints(issue,node)],p=paints[issue.paintIndex!];
      if(!p||p.type!=='SOLID')throw new Error('目标颜色已变化，请重新检查');
      const now=resolvedColor(variable.resolveForConsumer(node).value);
      if(!now||!equalColor(now,target))throw new Error('团队变量在准备后已更新或模式已切换，请重新检查');
      // The API returns the bound paint. Set the fallback value before binding, then preserve that returned object.
      const fallback={...p,color:{r:target.r,g:target.g,b:target.b},opacity:target.a};
      paints[issue.paintIndex!]=figma.variables.setBoundVariableForPaint(fallback,'color',variable);
      await clearPaintStyle(issue,node);assignPaints(issue,node,paints);
    };
  }
  if(action.kind==='color') {
    const token=SEMANTICS.find(t=>t.name===action.token&&t.hex===action.hex&&t.alpha===action.alpha);
    if(!token)throw new Error('不支持的规范颜色');
    return async()=>{
      const paints=[...currentPaints(issue,node)];const p=paints[issue.paintIndex!];if(p.type!=='SOLID')throw new Error('目标填充不是纯色');
      const unbound=figma.variables.setBoundVariableForPaint(p,'color',null);
      paints[issue.paintIndex!]={...unbound,color:{r:parseInt(action.hex.slice(1,3),16)/255,g:parseInt(action.hex.slice(3,5),16)/255,b:parseInt(action.hex.slice(5,7),16)/255},opacity:action.alpha};
      await clearPaintStyle(issue,node);assignPaints(issue,node,paints);
    };
  }
  if(action.kind==='radius'||action.kind==='spacing') {
    const allowed=action.kind==='radius'?['topLeftRadius','topRightRadius','bottomLeftRadius','bottomRightRadius']:['itemSpacing','counterAxisSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','gridRowGap','gridColumnGap'];
    if(!allowed.includes(issue.field)||!(issue.field in node))throw new Error('图层不支持该'+(action.kind==='radius'?'圆角':'间距')+'修改');
    return async()=>{node.setBoundVariable(issue.field as VariableBindableNodeField,null);(node as unknown as Record<string,unknown>)[issue.field]=action.value;};
  }
  if(node.type!=='TEXT')throw new Error('目标图层不是文字');
  const start=issue.start!,end=issue.end!;
  const fonts=node.getStyledTextSegments(['fontName'],start,end).map(r=>r.fontName);
  await Promise.all(fonts.map(font=>figma.loadFontAsync(font)));
  if(action.kind==='font') {
    await figma.loadFontAsync(action.font);
    return async()=>{node.setRangeBoundVariable(start,end,'fontFamily',null);node.setRangeBoundVariable(start,end,'fontStyle',null);node.setRangeBoundVariable(start,end,'fontWeight',null);node.setRangeFontName(start,end,action.font);};
  }
  if(action.kind==='lineHeight')return async()=>{node.setRangeBoundVariable(start,end,'lineHeight',null);node.setRangeLineHeight(start,end,{unit:action.unit,value:action.value});};
  return async()=>{node.setRangeBoundVariable(start,end,'fontSize',null);node.setRangeFontSize(start,end,action.value);};
}
async function loadRangeFonts(node:TextNode,issue:Issue) {
  const fonts=node.getStyledTextSegments(['fontName'],issue.start!,issue.end!).map(s=>s.fontName);
  await Promise.all(fonts.map(font=>figma.loadFontAsync(font)));
}
function actualPaintStyle(issue:Issue,node:SceneNode) {
  return issue.start!==undefined&&node.type==='TEXT'?node.getRangeFillStyleId(issue.start,issue.end!):issue.field==='strokes'&&'strokeStyleId'in node?node.strokeStyleId:'fillStyleId'in node?node.fillStyleId:'';
}
function textSegments(node:TextNode,issue:Issue) {
  const start=issue.start!,end=issue.end!;
  const segments=node.getStyledTextSegments(['fontName','fontSize','textStyleId','fills','fillStyleId','lineHeight','letterSpacing','textCase','textDecoration','paragraphIndent','paragraphSpacing','boundVariables'],start,end);
  let cursor=start;
  for(const segment of segments) {if(segment.start!==cursor||segment.end<=segment.start||segment.end>end)throw new Error('文字区间读回不完整，请重新检查');cursor=segment.end;}
  if(cursor!==end)throw new Error('文字区间读回不完整，请重新检查');
  return segments;
}
function close(a:number,b:number) {return Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=COLOR_EPSILON;}
function sameColor(p:Paint|undefined,target:RGBA) {return p?.type==='SOLID'&&close(p.color.r,target.r)&&close(p.color.g,target.g)&&close(p.color.b,target.b)&&close(p.opacity??1,target.a);}
/** A resolved setter is not evidence of success. Read the actual binding and attributes before logging an applied repair. */
export async function verifyRepair(issue:Issue,node:SceneNode,option:RepairOption):Promise<void> {
  const action=option.action;
  if(action.kind==='autoLayout')throw new Error('自动布局验证需专用处理');
  if(action.kind==='candidate') {
    const cached=prepared.get(option);if(!cached||cached.node!==node)throw new Error('修复目标记录已过期，无法确认关联');
    const expected=cached.expected;
    if(expected.kind==='textStyle') {
      if(node.type!=='TEXT')throw new Error('目标文字图层已变化');
      const actual=await withTimeout(figma.getStyleByIdAsync(expected.id),'验证样式关联',8000);
      if(!actual||actual.id!==expected.id||actual.type!=='TEXT'||(expected.key&&actual.key!==expected.key))throw new Error('文字样式 key 读回不符，关联未完成');
      for(const segment of textSegments(node,issue)) {
        if(segment.textStyleId!==expected.id)throw new Error('部分文字区间未关联目标团队样式');
        if(!matchesTextStyle(node,{...issue,start:segment.start,end:segment.end},expected.style))throw new Error('文字样式已关联，但文字属性读回与目标不同');
      }
      return;
    }
    const ranges=issue.start!==undefined&&node.type==='TEXT'?textSegments(node,issue).map(s=>({paints:s.fills,styleId:s.fillStyleId})):[{paints:currentPaints(issue,node),styleId:actualPaintStyle(issue,node)}];
    if(expected.kind==='paintStyle') {
      const actual=await withTimeout(figma.getStyleByIdAsync(expected.id),'验证样式关联',8000);
      if(!actual||actual.id!==expected.id||actual.type!=='PAINT'||(expected.key&&actual.key!==expected.key))throw new Error('颜色样式 key 读回不符，关联未完成');
      for(const range of ranges)if(range.styleId!==expected.id||JSON.stringify(comparablePaints(range.paints))!==JSON.stringify(comparablePaints(expected.paints)))throw new Error('颜色样式或实际填充未关联目标值');
      return;
    }
    const actual=await withTimeout(figma.variables.getVariableByIdAsync(expected.id),'验证变量关联',8000);
    if(!actual||actual.id!==expected.id||actual.resolvedType!=='COLOR'||(expected.key&&actual.key!==expected.key))throw new Error('颜色变量 key 读回不符，关联未完成');
    const value=resolvedColor(actual.resolveForConsumer(node).value);
    if(!value||!equalColor(value,expected.value))throw new Error('颜色变量当前模式值在修复后变化，请重新检查');
    for(const range of ranges) {
      const paint=range.paints[issue.paintIndex!];
      if(paint?.type!=='SOLID'||paint.boundVariables?.color?.id!==expected.id)throw new Error('颜色变量绑定读回失败，未建立目标关联');
      if(range.styleId)throw new Error('颜色样式关联未解除，变量可能被覆盖');
      if(!sameColor(paint,expected.value))throw new Error('已绑定变量，但颜色或透明度读回与目标不同');
    }
    return;
  }
  if(action.kind==='color') {
    const target={r:parseInt(action.hex.slice(1,3),16)/255,g:parseInt(action.hex.slice(3,5),16)/255,b:parseInt(action.hex.slice(5,7),16)/255,a:action.alpha};
    const ranges=issue.start!==undefined&&node.type==='TEXT'?textSegments(node,issue).map(s=>({paints:s.fills,styleId:s.fillStyleId})):[{paints:currentPaints(issue,node),styleId:actualPaintStyle(issue,node)}];
    for(const range of ranges) {const paint=range.paints[issue.paintIndex!];if(!sameColor(paint,target)||paint?.type==='SOLID'&&paint.boundVariables?.color||range.styleId)throw new Error('规范颜色读回不符或旧关联未解除');}
    return;
  }
  if(action.kind==='radius'||action.kind==='spacing') {
    const value=(node as unknown as Record<string,unknown>)[issue.field];
    if(typeof value!=='number'||!close(value,action.value)||node.boundVariables?.[issue.field as VariableBindableNodeField])throw new Error('尺寸值读回不符或旧变量关联未解除');
    return;
  }
  if(node.type!=='TEXT')throw new Error('目标文字图层已变化');
  for(const s of textSegments(node,issue)) {
    if(action.kind==='font'&&(s.fontName.family!==action.font.family||s.fontName.style!==action.font.style||s.boundVariables?.fontFamily||s.boundVariables?.fontStyle||s.boundVariables?.fontWeight))throw new Error('字体读回不符或旧变量关联未解除');
    if(action.kind==='fontSize'&&(!close(s.fontSize,action.value)||s.boundVariables?.fontSize))throw new Error('字号读回不符或旧变量关联未解除');
    if(action.kind==='lineHeight'&&(s.lineHeight.unit!==action.unit||!close(s.lineHeight.value,action.value)||s.boundVariables?.lineHeight))throw new Error('行高读回不符或旧变量关联未解除');
  }
}

async function clearPaintStyle(issue:Issue,node:SceneNode) {
  const style=actualPaintStyle(issue,node);
  if(style==='')return;
  if(issue.start!==undefined&&node.type==='TEXT')await node.setRangeFillStyleIdAsync(issue.start,issue.end!,'');
  else if(issue.field==='strokes'&&'setStrokeStyleIdAsync'in node)await node.setStrokeStyleIdAsync('');
  else if('setFillStyleIdAsync'in node)await node.setFillStyleIdAsync('');
}
/** Guards describe physical layer state, not library caches or transient permission/consumer-resolution metadata. */
export async function repairGuard(node:SceneNode) {
  const ancestors=[];
  for(let p:BaseNode|null=node;p&&p.type!=='DOCUMENT';p=p.parent)ancestors.push([p.id,p.name,p.type,'visible'in p?p.visible:undefined,'locked'in p?p.locked:undefined,'explicitVariableModes'in p?p.explicitVariableModes:undefined]);
  return JSON.stringify({id:node.id,type:node.type,name:node.name,ancestors,x:node.x,y:node.y,width:node.width,height:node.height,
    rotation:'rotation'in node?node.rotation:undefined,
    layout:'layoutMode'in node?[node.layoutMode,node.itemSpacing,node.counterAxisSpacing,node.paddingTop,node.paddingRight,node.paddingBottom,node.paddingLeft,node.primaryAxisSizingMode,node.counterAxisSizingMode,node.primaryAxisAlignItems,node.counterAxisAlignItems,node.layoutWrap]:undefined,
    corners:'topLeftRadius'in node?[node.topLeftRadius,node.topRightRadius,node.bottomLeftRadius,node.bottomRightRadius]:undefined,
    radiusContext:'topLeftRadius'in node?readRadiusContext(node):undefined,
    boundVariables:node.boundVariables,explicitVariableModes:node.explicitVariableModes,
    fills:'fills'in node?node.fills:undefined,fillStyleId:'fillStyleId'in node?node.fillStyleId:undefined,strokes:'strokes'in node?node.strokes:undefined,strokeStyleId:'strokeStyleId'in node?node.strokeStyleId:undefined,
    text:node.type==='TEXT'?node.characters:undefined,textLeadingTrim:node.type==='TEXT'?node.leadingTrim:undefined,
    textAttributes:node.type==='TEXT'?node.getStyledTextSegments(['fontName','fontSize','textStyleId','fills','fillStyleId','lineHeight','letterSpacing','textCase','textDecoration','paragraphIndent','paragraphSpacing','boundVariables']):undefined},(_key,value)=>typeof value==='symbol'?String(value):value);
}

export async function captureRepairState(issue:Issue,node:SceneNode,option:RepairOption):Promise<()=>Promise<void>> {
  const action=option.action;
  if(issue.category==='fill'||issue.category==='stroke') {
    const original=JSON.parse(JSON.stringify(currentPaints(issue,node))) as Paint[];
    const style=issue.start!==undefined&&node.type==='TEXT'?node.getRangeFillStyleId(issue.start,issue.end!):issue.field==='strokes'&&'strokeStyleId'in node?node.strokeStyleId:'fillStyleId'in node?node.fillStyleId:'';
    return async()=>{
      await clearPaintStyle(issue,node);
      assignPaints(issue,node,original);
      if(typeof style==='string'&&style) {
        if(issue.start!==undefined&&node.type==='TEXT')await node.setRangeFillStyleIdAsync(issue.start,issue.end!,style);
        else if(issue.field==='strokes'&&'setStrokeStyleIdAsync'in node)await node.setStrokeStyleIdAsync(style);
        else if('setFillStyleIdAsync'in node)await node.setFillStyleIdAsync(style);
      }
    };
  }
  if((action.kind==='radius'||action.kind==='spacing')&&issue.field in node) {
    const value=(node as unknown as Record<string,unknown>)[issue.field];
    const alias=node.boundVariables?.[issue.field as VariableBindableNodeField];
    const variable=alias?await withTimeout(figma.variables.getVariableByIdAsync(alias.id),'读取恢复变量',8000):null;
    if(alias&&!variable)throw new Error('原尺寸变量无法读取，跳过修复');
    return async()=>{node.setBoundVariable(issue.field as VariableBindableNodeField,null);(node as unknown as Record<string,unknown>)[issue.field]=value;if(variable)node.setBoundVariable(issue.field as VariableBindableNodeField,variable);};
  }
  if(node.type!=='TEXT')return async()=>{};
  const segments=node.getStyledTextSegments(['fontName','fontSize','textStyleId','boundVariables','lineHeight','letterSpacing','textCase','textDecoration','paragraphIndent','paragraphSpacing'],issue.start!,issue.end!);
  const aliases=new Map<string,Variable>();
  for(const segment of segments)for(const alias of Object.values(segment.boundVariables??{}))if(alias){const variable=await withTimeout(figma.variables.getVariableByIdAsync(alias.id),'读取恢复变量',8000);if(!variable)throw new Error('原文字变量无法读取，跳过修复');aliases.set(alias.id,variable);}
  return async()=>{
    for(const s of segments) {
      await figma.loadFontAsync(s.fontName);
      if(action.kind==='candidate')await node.setRangeTextStyleIdAsync(s.start,s.end,s.textStyleId);
      node.setRangeFontName(s.start,s.end,s.fontName);node.setRangeFontSize(s.start,s.end,s.fontSize);
      if(action.kind==='lineHeight')node.setRangeLineHeight(s.start,s.end,s.lineHeight);
      if(action.kind==='candidate') {
        node.setRangeLineHeight(s.start,s.end,s.lineHeight);node.setRangeLetterSpacing(s.start,s.end,s.letterSpacing);
        node.setRangeTextCase(s.start,s.end,s.textCase);node.setRangeTextDecoration(s.start,s.end,s.textDecoration);
        node.setRangeParagraphIndent(s.start,s.end,s.paragraphIndent);node.setRangeParagraphSpacing(s.start,s.end,s.paragraphSpacing);
      }
      const fields: VariableBindableTextField[]=action.kind==='candidate'?['fontFamily','fontStyle','fontSize','fontWeight','lineHeight','letterSpacing','paragraphIndent','paragraphSpacing']:['fontFamily','fontStyle','fontSize','lineHeight'];
      if(action.kind==='font')fields.push('fontWeight');
      for(const field of fields)node.setRangeBoundVariable(s.start,s.end,field,s.boundVariables?.[field]?aliases.get(s.boundVariables[field]!.id)!:null);
    }
  };
}
