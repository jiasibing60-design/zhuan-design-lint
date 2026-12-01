import type { Issue, Settings } from '../shared/types';
import { withTimeout } from './async';

const componentTypes=new Set(['COMPONENT','COMPONENT_SET','INSTANCE']);
const detailTypes=new Set(['TEXT','VECTOR','ELLIPSE','LINE']);
const close=(a:number,b:number)=>Math.abs(a-b)<=2;
const exact=(a:number,b:number)=>Math.abs(a-b)<0.01;
const snap=(v:number,step:number)=>v<=0?0:Math.max(step,Math.round(v/step)*step);
type CardFrame=FrameNode;
type CardChild=SceneNode&LayoutMixin&AutoLayoutChildrenMixin;
const layoutChild=(c:SceneNode):c is CardChild=>'layoutPositioning'in c&&'resizeWithoutConstraints'in c;
function tree(node:SceneNode):SceneNode[] {return [node,...('children'in node?node.children.flatMap(tree):[])];}
function canFillWidth(c:SceneNode) {return c.type==='TEXT'||('layoutMode'in c&&['VERTICAL','HORIZONTAL'].includes(c.layoutMode));}
const spacingFields=['itemSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft'] as const;
export interface CardLayoutPlan {
  direction:'VERTICAL'|'HORIZONTAL'; gap:number;
  padding:{top:number;right:number;bottom:number;left:number};
  align:'MIN'|'CENTER'|'MAX'; flowIds:string[];absoluteIds:string[];fillIds:string[];
}
function isCard(node:SceneNode):node is CardFrame {
  if(node.type!=='FRAME'||node.layoutMode!=='NONE'||node.children.length<1||node.children.length>40)return false;
  if(node.width<64||node.height<24)return false;
  for(let p:BaseNode|null=node;p&&p.type!=='PAGE';p=p.parent)if(componentTypes.has(p.type)||('locked'in p&&p.locked)||('visible'in p&&!p.visible))return false;
  return /卡片|card|cell|列表项|信息块|item/i.test(node.name)||(Array.isArray(node.fills)&&node.fills.some(p=>p.visible!==false&&p.type==='SOLID')&&node.children.length>=2&&node.width<=1200);
}
/** Only infer a single aligned flow; decoration overlap, component contents and intentional text truncation remain manual. */
export function inferCardLayout(node:SceneNode,settings:Settings):{plan?:CardLayoutPlan;reason?:string;candidate:boolean} {
  if(!settings.autoLayout||!isCard(node))return {candidate:false};
  if(!node.children.every(layoutChild))return {candidate:true,reason:'含不支持自动布局的内容图层'};
  const descendants=node.children.flatMap(tree);
  if(descendants.length>500)return {candidate:true,reason:'卡片内容过多，请先确认分组'};
  if(descendants.some(c=>componentTypes.has(c.type)||c.locked||('isMask'in c&&c.isMask)))return {candidate:true,reason:'含组件、锁定内容或蒙版，保留现有布局'};
  if(node.children.some(c=>'rotation'in c&&Math.abs(c.rotation)>0.01))return {candidate:true,reason:'含旋转内容，需确认卡片排版'};
  if(node.children.some(c=>c.type==='GROUP'))return {candidate:true,reason:'含普通分组，请先确认并转换为画板'};
  if(descendants.some(c=>c.type==='TEXT'&&(c.hasMissingFont||c.textAutoResize==='TRUNCATE'||c.textTruncation==='ENDING'||c.maxLines!==null&&c.maxLines!==undefined)))return {candidate:true,reason:'含缺失字体或截断文字，保留现有排版'};
  if(node.targetAspectRatio||descendants.some(c=>'targetAspectRatio'in c&&c.targetAspectRatio))return {candidate:true,reason:'卡片或内容锁定了宽高比，保留现有适配方式'};
  if(spacingFields.some(field=>node.boundVariables?.[field]))return {candidate:true,reason:'卡片间距已关联变量，需确认后转换'};
  const step=(node.children.filter(c=>c.visible&&c.type!=='RECTANGLE').every(c=>detailTypes.has(c.type))?4:8)*settings.dpScale;
  const backdrop=(c:SceneNode)=>c.type==='RECTANGLE'&&close(c.x,0)&&close(c.y,0)&&close(c.width,node.width)&&close(c.height,node.height);
  const absolute=node.children.filter(c=>!c.visible||backdrop(c));
  const flow=node.children.filter(c=>!absolute.includes(c));
  if(!flow.length)return {candidate:true,reason:'卡片没有可转换的内容图层'};
  const firstFlow=Math.min(...flow.map(c=>node.children.indexOf(c)));
  if(absolute.some(c=>c.visible&&node.children.indexOf(c)>firstFlow))return {candidate:true,reason:'覆盖内容的整块图层需要确认用途，保留原层级'};
  if(flow.some(c=>c.x<-.01||c.y<-.01||c.x+c.width>node.width+2||c.y+c.height>node.height+2))return {candidate:true,reason:'内容超出卡片边界，需确认布局范围'};
  const x=Math.min(...flow.map(c=>c.x)),y=Math.min(...flow.map(c=>c.y));
  const right=Math.max(...flow.map(c=>c.x+c.width)),bottom=Math.max(...flow.map(c=>c.y+c.height));
  const candidate=(direction:'VERTICAL'|'HORIZONTAL')=>{
    const vertical=direction==='VERTICAL';
    const ordered=[...flow].sort((a,b)=>vertical?a.y-b.y:a.x-b.x);
    const gaps=ordered.slice(1).map((c,i)=>vertical?c.y-(ordered[i].y+ordered[i].height):c.x-(ordered[i].x+ordered[i].width));
    if(gaps.some(g=>g<-.1))return;
    const starts=ordered.map(c=>vertical?c.x:c.y),ends=ordered.map(c=>vertical?c.x+c.width:c.y+c.height),centers=starts.map((v,i)=>(v+ends[i])/2);
    const aligned=(v:number[])=>Math.max(...v)-Math.min(...v)<=2;
    const align=aligned(starts)?'MIN':aligned(centers)?'CENTER':aligned(ends)?'MAX':undefined;
    if(!align)return;
    if(gaps.length>1&&Math.max(...gaps)-Math.min(...gaps)>step*2)return;
    const gap=gaps.length?snap([...gaps].sort((a,b)=>a-b)[Math.floor(gaps.length/2)],step):0;
    const fill=vertical?ordered.filter(c=>canFillWidth(c)&&close(c.x,x)&&close(c.x+c.width,right)&&c.width>node.width*.55):ordered.filter((c,i)=>i===ordered.length-1&&c.type==='TEXT'&&c.width>node.width*.4);
    const padding={top:snap(y,step),right:snap(node.width-right,step),bottom:snap(node.height-bottom,step),left:snap(x,step)};
    if(padding.left+padding.right>=node.width)return;
    return {direction,gap,padding,align,flowIds:ordered.map(c=>c.id),absoluteIds:absolute.map(c=>c.id),fillIds:fill.map(c=>c.id)} as CardLayoutPlan;
  };
  const plan=candidate('VERTICAL')??candidate('HORIZONTAL');
  return plan?{candidate:true,plan}:{candidate:true,reason:'卡片含重叠或多列内容，需先确认分组后转换'};
}
export function cardLayoutIssue(node:SceneNode,settings:Settings):Issue|undefined {
  const inferred=inferCardLayout(node,settings);if(!inferred.candidate)return;
  const id=node.id+':card-auto-layout:layout';
  const actual=inferred.plan?'普通卡片 · 可适配自动布局':'普通卡片 · 需确认内容分组';
  const expected=inferred.plan?'转换为适配宽度的自动布局，间距与内边距对齐布局基线':inferred.reason!;
  const names:string[]=[];for(let p:BaseNode|null=node;p&&p.type!=='DOCUMENT';p=p.parent)names.unshift(p.name);
  return {id,fingerprint:JSON.stringify([id,actual,expected]),nodeId:node.id,nodeName:node.name,nodeType:node.type,path:names.join(' / '),category:'layout',severity:inferred.plan?'error':'warning',rule:'card-auto-layout',field:'layout',title:'卡片可适配自动布局',actual,expected,suggestions:[]};
}
export function cardLayoutGuard(node:SceneNode) {
  if(node.type!=='FRAME')throw new Error('卡片已不再是画板');
  return JSON.stringify(tree(node).map(c=>({id:c.id,type:c.type,parent:c.parent?.id,name:c.name,x:c.x,y:c.y,width:c.width,height:c.height,visible:c.visible,locked:c.locked,rotation:'rotation'in c?c.rotation:0,mask:'isMask'in c?c.isMask:false,fills:'fills'in c?c.fills:undefined,boundVariables:c.boundVariables,layout:layoutChild(c)?[c.layoutPositioning,c.layoutSizingHorizontal,c.layoutSizingVertical,c.layoutGrow,c.layoutAlign]:undefined,constraints:'constraints'in c?c.constraints:undefined,aspect:'targetAspectRatio'in c?c.targetAspectRatio:undefined,limits:[c.minWidth,c.maxWidth,c.minHeight,c.maxHeight],frame:'layoutMode'in c?[c.layoutMode,c.layoutWrap,c.primaryAxisSizingMode,c.counterAxisSizingMode,c.primaryAxisAlignItems,c.counterAxisAlignItems,c.counterAxisAlignContent,c.itemSpacing,c.paddingTop,c.paddingRight,c.paddingBottom,c.paddingLeft,c.itemReverseZIndex,c.strokesIncludedInLayout,c.counterAxisSpacing]:undefined,text:c.type==='TEXT'?[c.characters,c.textAutoResize,c.textTruncation,c.maxLines,c.getStyledTextSegments(['fontName','fontSize','lineHeight'])]:undefined})),(_key,value)=>typeof value==='symbol'?String(value):value);
}
/** Load every affected font before mutation. Font failure or changes during preparation leave the card intact. */
export async function prepareCardLayout(node:SceneNode,settings:Settings) {
  if(node.type!=='FRAME')throw new Error('仅支持普通卡片画板');
  const inference=inferCardLayout(node,settings);if(!inference.plan)throw new Error(inference.reason??'卡片布局已变化');
  const guard=cardLayoutGuard(node),fonts=new Map<string,FontName>();
  for(const c of tree(node))if(c.type==='TEXT')for(const s of c.getStyledTextSegments(['fontName']))fonts.set(JSON.stringify(s.fontName),s.fontName);
  await Promise.all([...fonts.values()].map(font=>withTimeout(figma.loadFontAsync(font),'加载卡片文字字体',8000)));
  if(cardLayoutGuard(node)!==guard)throw new Error('加载字体时卡片内容已变化，请重新检查');
  const plan=inference.plan,children=node.children.filter(layoutChild);
  const original={width:node.width,height:node.height,layoutMode:node.layoutMode,primaryAxisSizingMode:node.primaryAxisSizingMode,counterAxisSizingMode:node.counterAxisSizingMode,primaryAxisAlignItems:node.primaryAxisAlignItems,counterAxisAlignItems:node.counterAxisAlignItems,counterAxisAlignContent:node.counterAxisAlignContent,counterAxisSpacing:node.counterAxisSpacing,strokesIncludedInLayout:node.strokesIncludedInLayout,itemSpacing:node.itemSpacing,paddingTop:node.paddingTop,paddingRight:node.paddingRight,paddingBottom:node.paddingBottom,paddingLeft:node.paddingLeft,layoutWrap:node.layoutWrap,itemReverseZIndex:node.itemReverseZIndex,layoutGrow:node.layoutGrow,layoutAlign:node.layoutAlign,children:children.map(c=>({node:c,x:c.x,y:c.y,width:c.width,height:c.height,position:c.layoutPositioning,grow:c.layoutGrow,align:c.layoutAlign,h:c.layoutSizingHorizontal,v:c.layoutSizingVertical,textAutoResize:c.type==='TEXT'?c.textAutoResize:undefined,constraints:'constraints'in c?{...c.constraints}:undefined}))};
  const sizedFrames=original.children.filter(c=>c.node.type==='FRAME'&&c.node.layoutMode!=='NONE').map(c=>({node:c.node as FrameNode,primary:(c.node as FrameNode).primaryAxisSizingMode,counter:(c.node as FrameNode).counterAxisSizingMode}));
  // Hidden decorations keep their original stack slots; only the flow slots are reordered.
  const ordered=[...children];let nextFlow=0;
  for(let i=0;i<ordered.length;i++)if(plan.flowIds.includes(ordered[i].id)){const id=plan.flowIds[nextFlow++];ordered[i]=children.find(c=>c.id===id)!;}
  let started=false;
  const rollback=async()=>{
    if(!started)return;
    // Restore while sizing shorthands are applicable, then restore geometry with recursive constraint resizing disabled.
    for(const c of original.children){c.node.layoutPositioning='ABSOLUTE';c.node.layoutGrow=c.grow;c.node.layoutAlign=c.align;if(c.node.type==='TEXT'&&c.textAutoResize!==undefined)c.node.textAutoResize=c.textAutoResize;}
    for(const c of sizedFrames){c.node.primaryAxisSizingMode=c.primary;c.node.counterAxisSizingMode=c.counter;}
    Object.assign(node,{primaryAxisSizingMode:original.primaryAxisSizingMode,counterAxisSizingMode:original.counterAxisSizingMode,primaryAxisAlignItems:original.primaryAxisAlignItems,counterAxisAlignItems:original.counterAxisAlignItems,counterAxisAlignContent:original.counterAxisAlignContent,counterAxisSpacing:original.counterAxisSpacing,strokesIncludedInLayout:original.strokesIncludedInLayout,itemSpacing:original.itemSpacing,paddingTop:original.paddingTop,paddingRight:original.paddingRight,paddingBottom:original.paddingBottom,paddingLeft:original.paddingLeft,layoutWrap:original.layoutWrap,itemReverseZIndex:original.itemReverseZIndex});
    for(const c of original.children)c.node.layoutPositioning=c.position;
    node.layoutMode=original.layoutMode;node.layoutGrow=original.layoutGrow;node.layoutAlign=original.layoutAlign;
    node.resizeWithoutConstraints(original.width,original.height);
    original.children.forEach((c,i)=>{node.insertChild(i,c.node);if(c.constraints&&'constraints'in c.node)c.node.constraints=c.constraints;c.node.resizeWithoutConstraints(c.width,c.height);c.node.x=c.x;c.node.y=c.y;});
    started=false;
  };
  const execute=async()=>{
    if(cardLayoutGuard(node)!==guard)throw new Error('卡片已在准备后变化，请重新检查');
    started=true;
    node.layoutMode=plan.direction;
    // Remove every child temporarily from flow to avoid transient background growth and FILL/HUG cycles.
    for(const c of children)c.layoutPositioning='ABSOLUTE';
    node.layoutWrap='NO_WRAP';node.itemReverseZIndex=false;node.strokesIncludedInLayout=false;node.primaryAxisAlignItems='MIN';node.counterAxisAlignItems=plan.align;node.itemSpacing=plan.gap;
    Object.assign(node,{paddingTop:plan.padding.top,paddingRight:plan.padding.right,paddingBottom:plan.padding.bottom,paddingLeft:plan.padding.left});
    const parentDirection=node.parent&&'layoutMode'in node.parent?node.parent.layoutMode:'NONE';
    const fillWidth=parentDirection==='VERTICAL'&&original.layoutAlign==='STRETCH'||parentDirection==='HORIZONTAL'&&original.layoutGrow===1;
    node.layoutSizingHorizontal=fillWidth?'FILL':'FIXED';
    node.layoutSizingVertical='HUG';
    ordered.forEach((c,i)=>node.insertChild(i,c));
    for(const id of plan.flowIds) {
      const c=children.find(v=>v.id===id)!;c.layoutPositioning='AUTO';c.layoutGrow=0;c.layoutAlign='INHERIT';
      c.layoutSizingHorizontal='FIXED';
      if(c.type==='TEXT') {c.textAutoResize='HEIGHT';c.layoutSizingVertical='HUG';}
      else c.layoutSizingVertical='FIXED';
      if(plan.fillIds.includes(id))c.layoutSizingHorizontal='FILL';
    }
    for(const c of original.children.filter(v=>plan.absoluteIds.includes(v.node.id))) {
      c.node.layoutPositioning='ABSOLUTE';
      if(c.node.visible){c.node.resizeWithoutConstraints(node.width+(c.width-original.width),node.height+(c.height-original.height));if('constraints'in c.node)c.node.constraints={horizontal:'STRETCH',vertical:'STRETCH'};}
      else c.node.resizeWithoutConstraints(c.width,c.height);
      c.node.x=c.x;c.node.y=c.y;
    }
  };
  const verify=async()=>{
    if(node.layoutMode!==plan.direction||node.layoutWrap!=='NO_WRAP'||node.itemReverseZIndex!==false||node.itemSpacing!==plan.gap||node.paddingTop!==plan.padding.top||node.paddingLeft!==plan.padding.left||node.paddingBottom!==plan.padding.bottom||node.paddingRight!==plan.padding.right||node.layoutSizingVertical!=='HUG')throw new Error('卡片自动布局未生效');
    if(node.children.length!==ordered.length||node.children.some((c,i)=>c.id!==ordered[i].id))throw new Error('卡片图层顺序读回不符');
    for(const id of plan.flowIds) {
      const c=children.find(v=>v.id===id)!;
      if(c.parent!==node||c.layoutPositioning!=='AUTO')throw new Error('卡片内容未加入自动布局');
      if(plan.fillIds.includes(id)&&c.layoutSizingHorizontal!=='FILL')throw new Error('卡片内容自适应未生效');
      if(c.type==='TEXT'&&(c.textAutoResize!=='HEIGHT'||c.layoutSizingVertical!=='HUG'))throw new Error('卡片文字未开启自适应换行与高度');
      if(c.visible&&(c.x<-.01||c.y<-.01||c.x+c.width>node.width+.1||c.y+c.height>node.height+.1))throw new Error('自动布局内容超出卡片，请确认尺寸限制');
    }
    for(const c of original.children.filter(v=>plan.absoluteIds.includes(v.node.id))) {
      if(c.node.layoutPositioning!=='ABSOLUTE'||!exact(c.node.x,c.x)||!exact(c.node.y,c.y))throw new Error('背景或隐藏图层定位读回不符');
      const width=c.node.visible?node.width+(c.width-original.width):c.width,height=c.node.visible?node.height+(c.height-original.height):c.height;
      if(!exact(c.node.width,width)||!exact(c.node.height,height))throw new Error('背景或隐藏图层尺寸读回不符');
    }
  };
  return {execute,rollback,verify};
}
