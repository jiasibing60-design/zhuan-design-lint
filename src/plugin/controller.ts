import { DEFAULT_SETTINGS } from '../shared/types';
import type { UIMessage, Settings, ScanResult, Scope, Issue, IgnoreEntry, RepairPlan, RepairLog, CleanupPlan, RepairItem, NodeSnapshot } from '../shared/types';
import { lintNode } from './rules';
import { createSnapshotReader, invalidateSnapshotLibraryCache } from './snapshot';
import { findCandidates } from './candidates';
import { repairItem, prepareRepair, repairGuard, captureRepairState, verifyRepair } from './repairs';
import { TEXT_LIBRARY_KEY, setTextLibrary, rememberTextStyles, textLibraryStatus } from './typography';
import { COLOR_LIBRARY_KEY, setColorLibrary, rememberColorStyles } from './color-library';
import { createCandidateContext, refreshLibraryStatus, invalidateLibraryCatalog, type CandidateContext } from './catalog';
import { withTimeout } from './async';
import { importance, groupIssues } from '../shared/focus';
import { automaticChoices, repairConflict } from './automatic';
import { buildCleanupPlan, prototypeReferences, validateCleanup, cleanupStillEligible } from './cleanup';
import { cardLayoutIssue, cardLayoutGuard, inferCardLayout, prepareCardLayout } from './auto-layout';
import { createScopeMappings } from './mappings';


figma.skipInvisibleInstanceChildren = false;
let settings: Settings = { ...DEFAULT_SETTINGS };
let ignored: IgnoreEntry[] = [];
let result: ScanResult | undefined;
let roots: string[] = [];
let scope: Scope = 'selection';
let pageId = figma.currentPage.id;
let generation = 0, scanning = false, pending = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let repairing=false, planning=false, autoRunning=false;
let cleanupSequence=0;
let cleanupPlan:{plan:CleanupPlan;guards:Map<string,string>}|undefined;
let repairSequence=0;
let currentPlan:{ plan:RepairPlan; guards:Map<string,string>; settings:string }|undefined;
const repairHistory:RepairLog[]=[];
const mappings=createScopeMappings();
let locating=false;
let locatedSelection='';
const post = (message: object) => figma.ui.postMessage(message);
const fail = (e: unknown) => post({ type:'error',message:e instanceof Error ? e.message : String(e) });
const storeKey = 'zhuan-design-lint-settings-v4';
const previousStoreKey = 'zhuan-design-lint-settings-v3';
const ignoreKey = 'zhuan-design-lint-ignored-v2';
const saveIgnored = () => figma.currentPage.setPluginData(ignoreKey,JSON.stringify(ignored));
function loadIgnored() {
  try { ignored = JSON.parse(figma.currentPage.getPluginData(ignoreKey) || '[]'); } catch { ignored = []; }
}
function sendResult() {
  if (!result) return;
  const all = [...result.issues,...result.ignored];
  result.issues = all.filter(issue => !ignored.some(i => i.fingerprint === issue.fingerprint));
  result.ignored = all.flatMap(issue => { const entry = ignored.find(i => i.fingerprint === issue.fingerprint); return entry ? [{ ...issue,ignore:entry }] : []; });
  post({ type:'result',result });
}
function sendSelection() {
  const selection=figma.currentPage.selection;
  const signature=JSON.stringify([...new Set(selection.map(n=>n.id))].sort());
  const changed=!locating&&signature!==locatedSelection&&!!result&&scope==='selection'&&signature!==JSON.stringify([...new Set(roots)].sort());
  post({type:'selection',count:selection.length,names:selection.slice(0,3).map(n=>n.name),changed});
}
async function sendLibraryStatus(refresh=false) {
  if(refresh){invalidateLibraryCatalog();invalidateSnapshotLibraryCache();}
  post({type:'library-status',...await refreshLibraryStatus({refreshText:refresh,refreshPaint:refresh,force:refresh})});
}
function nodeIssues(node:SceneNode,snapshot:NodeSnapshot,rules:Settings) {
  const card=rules.layout&&rules.checkSpec?cardLayoutIssue(node,rules):undefined;
  return [...lintNode(snapshot,rules),...(card?[card]:[])];
}
function onPage(node:BaseNode,expected:string) {let p:BaseNode|null=node;while(p&&p.type!=='PAGE')p=p.parent;return p?.id===expected;}
function ancestorOf(ancestor:BaseNode,node:BaseNode) {for(let p:BaseNode|null=node.parent;p;p=p.parent)if(p.id===ancestor.id)return true;return false;}
async function independentCardChoices(plan:RepairPlan) {
  const options=automaticChoices(plan.items);
  const entries=await Promise.all(options.map(async choice=>({choice,node:await figma.getNodeByIdAsync(plan.items.find(i=>i.issue.id===choice.issueId)!.issue.nodeId)})));
  const depth=(node:BaseNode|null)=>{let n=0;for(let p=node?.parent;p;p=p.parent)n++;return n;};
  entries.sort((a,b)=>depth(b.node!)-depth(a.node!));
  const chosen:typeof entries=[];
  for(const entry of entries)if(entry.node&&!chosen.some(other=>other.node&&(ancestorOf(other.node,entry.node!)||ancestorOf(entry.node!,other.node))))chosen.push(entry);
  return chosen.map(e=>e.choice);
}
async function issueGuard(issue:Issue,node:SceneNode) {
  return await repairGuard(node)+(issue.rule==='card-auto-layout'?'|'+cardLayoutGuard(node):'');
}
async function resolvedRepairItem(issue:Issue,node:SceneNode,snapshot:NodeSnapshot,context:CandidateContext):Promise<RepairItem> {
  if(issue.rule==='card-auto-layout') {
    const inferred=inferCardLayout(node,settings),plan=inferred.plan;
    return {issue,target:node.id+':autoLayout',note:plan?'按内容顺序转换自动布局，内容填充宽度；保留背景装饰。':inferred.reason??'需确认卡片内容分组',options:plan?[{id:'autoLayout',label:'转换为适配自动布局',detail:`${plan.direction==='VERTICAL'?'纵向':'横向'}排列 · 间距 ${plan.gap} · 内容填充可用宽度`,automatic:true,action:{kind:'autoLayout'}}]:[]};
  }
  const item=await repairItem(issue,node,snapshot,settings,context);
  const remembered=mappings.preferred(issue,item.options);
  if(remembered){item.options.forEach(o=>o.automatic=o===remembered);item.note='复用本检查范围内已确认的团队颜色用途。';}
  if(['missing-color-binding','color-outside-spec'].includes(issue.rule)&&!item.options.some(o=>o.automatic)&&!item.options.some(o=>o.action.kind==='candidate')&&context.errors().length)item.note=context.errors().join('；');
  return item;
}
async function sendRepairSummary() {
  const checked=result;if(!checked)return;
  const context=createCandidateContext(),reader=createSnapshotReader({colorContext:context});
  const items:RepairItem[]=[];
  const snapshots=new Map<string,Promise<{node:SceneNode;snapshot:NodeSnapshot}|undefined>>();
  for(const issue of checked.issues) {
    if(result!==checked)return;
    try {
      if(!snapshots.has(issue.nodeId))snapshots.set(issue.nodeId,(async()=>{const node=await figma.getNodeByIdAsync(issue.nodeId);return node&&node.type!=='PAGE'&&node.type!=='DOCUMENT'&&!node.removed&&onPage(node,checked.pageId)?{node,snapshot:await reader(node)}:undefined;})());
      const resolved=await snapshots.get(issue.nodeId)!;
      if(resolved)items.push(await resolvedRepairItem(issue,resolved.node,resolved.snapshot,context));
      else items.push({issue,target:issue.id,options:[],note:'图层已删除或移出检查页面，请重新检查'});
    }catch{items.push({issue,target:issue.id,options:[],note:'图层或团队库暂不可读取'});}
    if(items.length%40===0){post({type:'planning',label:`正在匹配可修复项目 · ${items.length} / ${checked.issues.length}`});await new Promise(resolve=>setTimeout(resolve,0));}
  }
  if(result!==checked)return;
  const choices=automaticChoices(items,Number.MAX_SAFE_INTEGER),automaticIds=new Set(choices.map(c=>c.issueId));
  const manual=items.filter(i=>!automaticIds.has(i.issue.id)&&i.options.length>0),review=items.filter(i=>!automaticIds.has(i.issue.id)&&!i.options.length);
  post({type:'repair-summary',automatic:choices.length,manual:groupIssues(manual.map(i=>i.issue)).length,review:groupIssues(review.map(i=>i.issue)).length,automaticIssueIds:[...automaticIds],manualIssueIds:manual.map(i=>i.issue.id),resultAt:checked.at});
  post({type:'mapping-status',count:mappings.count()});
}
const vectors = new Set(['VECTOR','BOOLEAN_OPERATION','STAR','POLYGON','ELLIPSE']);
function excluded(node: SceneNode, rules: Settings) {
  if (node.type === 'SLICE') return true;
  for (let p: BaseNode | null = node; p && p.type !== 'PAGE'; p = p.parent) {
    if ('visible' in p && !rules.includeHidden && !p.visible) return true;
    if ('locked' in p && !rules.includeLocked && p.locked) return true;
  }
  return false;
}
async function scan(useCurrentSelection = false) {
  if(repairing||planning) { pending=true; return; }
  if (scanning) { pending = true; return; }
  const run = ++generation;
  scanning = true;
  const started = Date.now();
  const scanSettings = { ...settings };
  currentPlan=undefined;
  post({ type:'scanning',scanned:0 });
  try {
    if (figma.currentPage.id !== pageId) { pageId = figma.currentPage.id; roots = []; result = undefined; loadIgnored(); }
    if (useCurrentSelection && scope === 'selection') {roots = figma.currentPage.selection.map(n => n.id);locatedSelection='';}
    mappings.bindScope(pageId,scope,roots);
    if (scope === 'selection' && roots.length === 0) throw new Error('请先在 Figma 中选中要交付的画板或图层');
    const selected = scope === 'page' ? [...figma.currentPage.children] : (await Promise.all(roots.map(id => figma.getNodeByIdAsync(id)))).filter((n): n is SceneNode => !!n && n.type !== 'PAGE' && n.type !== 'DOCUMENT' && !n.removed&&onPage(n,pageId));
    if (!selected.length && scope === 'selection') throw new Error('检查范围已被删除，请重新选择图层');
    const reader = createSnapshotReader();
    const visited = new Set<string>();
    const issues: Issue[] = [];
    const usedTextStyles=new Set<string>();
    const usedPaintStyles=new Set<string>();
    let scanned = 0, skipped = 0, unreadable = 0;
    const stack = [...selected].reverse();
    while (stack.length) {
      if (run !== generation || figma.currentPage.id !== pageId) { post({ type:'cancelled' }); return; }
      const node = stack.pop()!;
      if (visited.has(node.id) || node.removed) continue;
      visited.add(node.id);
      if (excluded(node,scanSettings)) { skipped++; continue; }
      if (vectors.has(node.type) && !scanSettings.includeVectors) skipped++;
      else {
        try { const snapshot=await reader(node); snapshot.runs?.forEach(r=>{if(r.styleId)usedTextStyles.add(r.styleId);if(r.fillStyleId)usedPaintStyles.add(r.fillStyleId);});if(snapshot.fillStyleId)usedPaintStyles.add(snapshot.fillStyleId);if(snapshot.strokeStyleId)usedPaintStyles.add(snapshot.strokeStyleId); issues.push(...nodeIssues(node,snapshot,scanSettings)); scanned++; }
        catch { unreadable++; }
      }
      if ('children' in node) stack.push(...[...node.children].reverse());
      if (visited.size % 80 === 0) { post({ type:'scanning',scanned }); await new Promise(resolve => setTimeout(resolve,0)); }
    }
    if (run !== generation || figma.currentPage.id !== pageId) { post({ type:'cancelled' }); return; }
    const notices: string[] = [];
    if (!scanSettings.includeHidden) notices.push('已跳过隐藏图层及其子树');
    if (!scanSettings.includeLocked) notices.push('已跳过锁定图层及其子树');
    if (!scanSettings.includeVectors) notices.push('未检查矢量图层');
    if (scanSettings.layout && scanSettings.checkSpec) notices.push(`已开启辅助布局核对：1dp = ${scanSettings.dpScale} Figma 单位。核对自动布局间距和带点击／按下原型动作的目标`);
    if (unreadable) notices.push(`${unreadable} 个图层读取失败，请重新检查`);
    result = { issues,ignored:[],scanned,skipped,unreadable,complete:unreadable === 0,scope,scopeNames:scope === 'page' ? [figma.currentPage.name] : selected.map(n => n.name),pageId,pageName:figma.currentPage.name,at:new Date().toISOString(),duration:Date.now()-started,settings:scanSettings,notices,repairHistory:[...repairHistory] };
    await rememberTextStyles(usedTextStyles);
    await rememberColorStyles(usedPaintStyles);
    post({type:'text-library-status',...textLibraryStatus()});
    sendResult();
    sendSelection();
    post({type:'planning',label:'正在匹配可修复项目…'});
    await sendLibraryStatus();
    await sendRepairSummary();
  } catch(e) { fail(e); }
  finally { scanning = false; if (pending&&!autoRunning) { pending = false; timer=setTimeout(()=>{void scan();},600); } }
}
function schedule() {
  if(repairing||planning||autoRunning) { pending=true; return; }
  if (!settings.live) return;
  if (scanning) { pending = true; return; }
  if (!result || !settings.live) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void scan(); },600);
}
async function locate(ids: string[]) {
  const found = await Promise.all([...new Set(ids)].slice(0,500).map(id => figma.getNodeByIdAsync(id)));
  const nodes = found.filter((n): n is SceneNode => !!n && n.type !== 'DOCUMENT' && n.type !== 'PAGE' && !n.removed);
  if (!nodes.length) throw new Error('图层已被删除，请重新检查');
  let page: BaseNode | null = nodes[0];
  while (page && page.type !== 'PAGE') page = page.parent;
  if (page?.type === 'PAGE' && page.id !== figma.currentPage.id) await figma.setCurrentPageAsync(page);
  const onPage = nodes.filter(node => { let p: BaseNode | null = node; while(p && p.type !== 'PAGE') p = p.parent; return p?.id === figma.currentPage.id; });
  locatedSelection=JSON.stringify(onPage.map(n=>n.id).sort());
  locating=true;try{figma.currentPage.selection = onPage;sendSelection();}finally{locating=false;}
  figma.viewport.scrollAndZoomIntoView(onPage);
  if (ids.length > 500) figma.notify('一次最多定位 500 个图层，其余问题请筛选后定位');
}
async function learnPageLibrary() {
  const learnedPage=figma.currentPage.id;
  const texts=new Set<string>(),paints=new Set<string>();
  const stack=[...figma.currentPage.children];let read=0;
  while(stack.length) {
    if(figma.currentPage.id!==learnedPage)throw new Error('已切换页面，请重新检查');
    const node=stack.pop()!;if(node.removed)continue;
    if(node.type==='TEXT'&&node.characters.length) {
      for(const r of node.getStyledTextSegments(['textStyleId','fillStyleId'])){if(r.textStyleId)texts.add(r.textStyleId);if(r.fillStyleId)paints.add(r.fillStyleId);}
    }else if('fillStyleId'in node&&typeof node.fillStyleId==='string'&&node.fillStyleId)paints.add(node.fillStyleId);
    if('strokeStyleId'in node&&typeof node.strokeStyleId==='string'&&node.strokeStyleId)paints.add(node.strokeStyleId);
    if('children'in node)stack.push(...node.children);
    if(++read%200===0)await new Promise(resolve=>setTimeout(resolve,0));
  }
  await rememberTextStyles(texts,true,{confirmSource:false});await rememberColorStyles(paints,true,{confirmSource:false});
}

async function makeRepairPlan(issueIds:string[],limit=100):Promise<RepairPlan> {
  planning=true;
  post({type:'planning',done:0,total:issueIds.length});
  try {
      if(scanning)throw new Error('请等待检查完成，再预览修复');
      if(!result)throw new Error('请先检查设计稿');
      const ids=[...new Set(issueIds)];
      if(ids.length>limit)throw new Error(`一次最多预览 ${limit} 项，请筛选后分批处理`);
      if(timer)clearTimeout(timer);
      const sequence=++repairSequence;
      const previewPage=figma.currentPage.id;
      const previewSettings=JSON.stringify(settings);
      const guards=new Map<string,string>();
      const plan:RepairPlan={id:'repair-'+sequence,pageId:previewPage,items:[],at:new Date().toISOString()};
      const reader=createSnapshotReader();
      const context=createCandidateContext();
      for(const id of ids) {
        const issue=result.issues.find(i=>i.id===id);
        if(!issue)continue;
        const node=await figma.getNodeByIdAsync(issue.nodeId);
        if(!node||node.type==='PAGE'||node.type==='DOCUMENT'||node.removed||!onPage(node,previewPage))throw new Error('图层已删除或移出检查页面，请重新检查');
        const before=await issueGuard(issue,node);
        const snapshot=await reader(node);
        if(!nodeIssues(node,snapshot,settings).some(i=>i.fingerprint===issue.fingerprint))throw new Error('设计稿已变化，请重新检查后预览');
        const item=await resolvedRepairItem(issue,node,snapshot,context);
        if(before!==await issueGuard(issue,node))throw new Error('生成预览期间图层已变化，请重新预览');
        guards.set(issue.id,before);plan.items.push(item);
        if(plan.items.length%10===0){post({type:'planning',done:plan.items.length,total:ids.length});await new Promise(resolve=>setTimeout(resolve,0));}
      }
      if(sequence!==repairSequence||figma.currentPage.id!==previewPage||previewSettings!==JSON.stringify(settings)||scanning)throw new Error('检查范围或设置已变化，请重新预览');
      currentPlan={plan,guards,settings:previewSettings};
      return plan;

  } finally {planning=false;}
}
async function applyRepairPlan(planId:string,choices:{issueId:string;optionId:string}[],automatic=false) {
      const stored=currentPlan;
      if(!stored||stored.plan.id!==planId||stored.plan.pageId!==figma.currentPage.id||stored.settings!==JSON.stringify(settings)||scanning)throw new Error('修复预览已过期，请重新预览');

      if(!choices.length||choices.length>100)throw new Error('请选择 1–100 项修复');
      const targets=new Set<string>();
      const selected=choices.map(choice=>{
        const item=stored.plan.items.find(i=>i.issue.id===choice.issueId);
        const option=item?.options.find(o=>o.id===choice.optionId);
        if(!item||!option)throw new Error('修复选项已变化');
        if(targets.has(item.target))throw new Error('同一个属性存在多个修复目标，请只保留一个');
        targets.add(item.target);return {item,option};
      }).sort((a,b)=>Number(a.option.action.kind==='autoLayout')-Number(b.option.action.kind==='autoLayout'));
      for(let i=0;i<selected.length;i++) if(selected.slice(0,i).some(other=>repairConflict(other,selected[i])))throw new Error('样式和属性修复存在冲突，请分批处理');
      repairing=true;currentPlan=undefined;if(timer)clearTimeout(timer);pending=false;
      const log:RepairLog={at:new Date().toISOString(),entries:[]};
      const applyContext=createCandidateContext();
      post({type:'repairing',done:0,total:selected.length});
      figma.commitUndo();
      try {
        for(const {item,option} of selected) {
          const entry:RepairLog['entries'][number]={nodeId:item.issue.nodeId,nodeName:item.issue.nodeName,issueId:item.issue.id,before:item.issue.actual,after:option.label,status:'skipped'};
          let rollback:(()=>Promise<void>)|undefined;
          let wrote=false;
          try {
            if(figma.currentPage.id!==stored.plan.pageId)throw new Error('已切换页面，跳过剩余修改');
            const node=await figma.getNodeByIdAsync(item.issue.nodeId);
            if(!node||node.type==='PAGE'||node.type==='DOCUMENT'||node.removed||!onPage(node,stored.plan.pageId))throw new Error('图层已删除或移出检查页面');
            const guard=await issueGuard(item.issue,node);
            if(guard!==stored.guards.get(item.issue.id))throw new Error('图层已在预览后发生变化，请重新预览');
            const card=option.action.kind==='autoLayout'?await prepareCardLayout(node,settings):undefined;
            const execute=card?card.execute:await prepareRepair(item.issue,node,option,applyContext);
            if(await issueGuard(item.issue,node)!==guard||figma.currentPage.id!==stored.plan.pageId)throw new Error('加载字体或变量时图层已变化，请重新预览');
            rollback=card?card.rollback:await captureRepairState(item.issue,node,option);
            if(await issueGuard(item.issue,node)!==guard||figma.currentPage.id!==stored.plan.pageId)throw new Error('准备恢复记录时图层已变化，请重新预览');
            wrote=true;await execute();
            await (card?card.verify():verifyRepair(item.issue,node,option));
            for(const sibling of stored.plan.items.filter(i=>i.issue.nodeId===node.id))stored.guards.set(sibling.issue.id,await issueGuard(sibling.issue,node));
            entry.status='applied';
            if(!automatic)mappings.remember(item.issue,option);
            if(option.action.kind==='candidate') {
              const c=option.action.candidate;
              entry.association=c.trustedTeam?c.kind==='textStyle'?'teamText':'teamColor':'local';
            }
          }catch(e){
            entry.message=e instanceof Error?e.message:String(e);
            if(wrote&&rollback) {
              entry.status='failed';
              try{await rollback();const node=await figma.getNodeByIdAsync(item.issue.nodeId);if(!node||node.type==='PAGE'||node.type==='DOCUMENT'||await issueGuard(item.issue,node)!==stored.guards.get(item.issue.id))throw new Error('恢复读回不符');entry.message+='；已恢复该项修改前的属性';}catch{entry.message+='；恢复未能确认，请使用 Figma 撤销';}
            }
          }
          log.entries.push(entry);post({type:'repairing',done:log.entries.length,total:selected.length});
        }
      }finally{
        figma.commitUndo();repairing=false;pending=false;
        if(figma.currentPage.id===stored.plan.pageId)repairHistory.push(log);
        const previous=result;
        await scan();
        const verified=result!==previous&&result?.complete===true&&result.pageId===stored.plan.pageId;
        if(!automatic)post({type:'repair-complete',log,automatic,undoBatches:1,verified,remaining:result?.issues.length,verificationMessage:verified?undefined:'本次复查未完成，请重新检查'});
      }
      return log;
}
async function cleanupReferences() {
  await withTimeout(figma.loadAllPagesAsync(),'读取页面原型引用',25000);
  return prototypeReferences(figma.root.children);
}
async function previewCleanup(cleanupScope:Scope) {
  if(scanning)throw new Error('请等待检查完成');
  planning=true;
  if(timer)clearTimeout(timer);
  try {
    const page=figma.currentPage;
    const selected=cleanupScope==='page'?[...page.children]:result?.pageId===page.id&&result.scope===cleanupScope?(await Promise.all(roots.map(id=>figma.getNodeByIdAsync(id)))).filter((n):n is SceneNode=>!!n&&n.type!=='PAGE'&&n.type!=='DOCUMENT'&&!n.removed):[...page.selection];
    if(cleanupScope==='selection'&&!selected.length)throw new Error('请先选择要清理的画板或图层');
    post({type:'planning',label:'正在核对页面原型引用…'});
    const refs=await cleanupReferences();
    post({type:'planning',label:'正在查找空文字、空分组和隐藏图层…'});
    const stored=await buildCleanupPlan(page,selected,refs,'cleanup-'+(++cleanupSequence));
    if(figma.currentPage.id!==page.id)throw new Error('已切换页面，请重新预览');
    cleanupPlan=stored;post({type:'cleanup-plan',plan:stored.plan});
  }finally {planning=false;}
}
async function applyCleanup(planId:string,nodeIds:string[]) {
  const stored=cleanupPlan;
  if(!stored||stored.plan.id!==planId||stored.plan.pageId!==figma.currentPage.id||scanning)throw new Error('清理预览已过期，请重新预览');
  const ids=[...new Set(nodeIds)];
  if(!ids.length||ids.length>500)throw new Error('请选择 1–500 个图层');
  if(ids.some(id=>!stored.plan.items.some(item=>item.id===id)))throw new Error('清理选项已变化');
  repairing=true;cleanupPlan=undefined;currentPlan=undefined;if(timer)clearTimeout(timer);pending=false;
  const entries:{name:string;status:'deleted'|'skipped';message?:string;descendants:number}[]=[];
  post({type:'cleaning',done:0,total:ids.length});
  figma.commitUndo();
  try {
    const refs=await cleanupReferences();
    for(const id of ids) {
      const item=stored.plan.items.find(i=>i.id===id)!;
      try {
        const node=await figma.getNodeByIdAsync(id);
        if(!node||node.type==='PAGE'||node.type==='DOCUMENT'||figma.currentPage.id!==stored.plan.pageId
          ||!await validateCleanup(item,node,stored.plan.pageId,refs,stored.guards.get(id)!))throw new Error('图层内容、锁定状态或引用已变化，请重新预览');
        if(figma.currentPage.id!==stored.plan.pageId||!cleanupStillEligible(item,node,stored.plan.pageId,prototypeReferences(figma.root.children)))throw new Error('页面或图层引用已变化，请重新预览');
        node.remove();entries.push({name:item.name,status:'deleted',descendants:item.descendants});
      }catch(e){entries.push({name:item.name,status:'skipped',descendants:0,message:e instanceof Error?e.message:String(e)});}
      post({type:'cleaning',done:entries.length,total:ids.length});
    }
  }finally {
    figma.commitUndo();repairing=false;pending=false;
    post({type:'cleanup-complete',entries});
    if(result&&figma.currentPage.id===stored.plan.pageId) {
      roots=roots.filter(id=>!entries.some((entry,i)=>entry.status==='deleted'&&ids[i]===id));
      if(scope==='selection'&&!roots.length){result=undefined;post({type:'reset',pageName:figma.currentPage.name});}
      else await scan();
    }
  }
}

let observedPage = figma.currentPage;
observedPage.on('nodechange',schedule);
figma.on('selectionchange',sendSelection);
figma.on('currentpagechange',() => { generation++; currentPlan=undefined;cleanupPlan=undefined;repairHistory.length=0;mappings.clear();post({type:'mapping-status',count:0});observedPage.off('nodechange',schedule); observedPage=figma.currentPage; observedPage.on('nodechange',schedule); if(timer)clearTimeout(timer);pending=false;roots=[];result=undefined;pageId=figma.currentPage.id;loadIgnored();post({ type:'reset',pageName:figma.currentPage.name }); });
figma.ui.onmessage = async (msg: UIMessage) => {
  try {
    if((repairing||planning||autoRunning)&&!['close','ready'].includes(msg.type))throw new Error('正在修复，请等待修改完成');
    if (msg.type === 'ready') {
      const stored = await figma.clientStorage.getAsync(storeKey);
      if (stored) {
        settings = normalizeSettings(stored);
      } else {
        const previous = await figma.clientStorage.getAsync(previousStoreKey);
        settings = normalizeSettings({ ...previous, layout: false, autoLayout: false });
      }
      setTextLibrary(await figma.clientStorage.getAsync(TEXT_LIBRARY_KEY));
      setColorLibrary(await figma.clientStorage.getAsync(COLOR_LIBRARY_KEY));
      post({type:'text-library-status',...textLibraryStatus()});
      loadIgnored();
      post({ type:'init',settings,pageName:figma.currentPage.name,count:figma.currentPage.selection.length });
      sendSelection();
      await sendLibraryStatus(true);
    } else if(msg.type==='retry-library') {
      if(scanning)throw new Error('请等待检查完成，再刷新团队库');
      planning=true;post({type:'planning',label:'正在核对团队库权限与最新样式…'});
      try{await learnPageLibrary();await sendLibraryStatus(true);}finally{planning=false;pending=false;}
      if(result)await scan();
      post({type:'library-retry-complete'});
    } else if(msg.type==='clear-mappings') {
      mappings.clear();post({type:'mapping-status',count:0});if(result)await sendRepairSummary();
    } else if(msg.type==='sync-text-library') {
      if(scanning)throw new Error('请等待检查完成，再同步团队文字库');
      planning=true;if(timer)clearTimeout(timer);post({type:'planning',label:'正在同步已发布团队文字样式…'});
      try {
        const ids=figma.currentPage.findAllWithCriteria({types:['TEXT']}).flatMap(n=>n.getStyledTextSegments(['textStyleId']).map(r=>r.textStyleId));
        const added=await rememberTextStyles(ids,true);
        await rememberColorStyles(figma.currentPage.findAll().flatMap(n=>[...('fillStyleId'in n&&typeof n.fillStyleId==='string'?[n.fillStyleId]:[]),...('strokeStyleId'in n&&typeof n.strokeStyleId==='string'?[n.strokeStyleId]:[])]),true);
        post({type:'text-library-synced',added,...textLibraryStatus()});
      }finally{planning=false;pending=false;}
      await sendLibraryStatus(true);if(result)await scan();
      post({type:'library-retry-complete'});
    } else if(msg.type==='repair-preview') {
      const plan=await makeRepairPlan(msg.issueIds);
      post({type:'repair-plan',plan,requestId:msg.requestId});
    } else if(msg.type==='repair-apply') {
      await applyRepairPlan(msg.planId,msg.choices);
    } else if(msg.type==='auto-repair') {
      if(scanning)throw new Error('请等待检查完成');
      autoRunning=true;
      if(timer)clearTimeout(timer);pending=false;
      try {
      post({type:'auto-start'});
      const nextScope=msg.scope??scope;
      const updateSelection=!result||nextScope!==scope;
      scope=nextScope;
      const beforeResult=result;
      await scan(updateSelection);
      if(!result||result===beforeResult)throw new Error('未完成检查，请重新选择范围');
      post({type:'planning',label:'正在读取本页已使用的团队样式…'});
      const autoPage=figma.currentPage.id;
      await learnPageLibrary();
      if(figma.currentPage.id!==autoPage)throw new Error('已切换页面，请重新检查');
      const combined:RepairLog={at:new Date().toISOString(),entries:[]};
      let undoBatches=0;
      let autoVerified=true;
      const attempted=new Set<string>();
      const blockers=new Map<string,{reason:string;count:number}>();
      for(let batch=0;;batch++) {
        if(!result||result.pageId!==autoPage)break;
        const candidates=result.issues.filter(i=>!attempted.has(i.fingerprint)).sort((a,b)=>Number(a.rule==='card-auto-layout')-Number(b.rule==='card-auto-layout')||importance(a).priority-importance(b).priority).slice(0,200);
        if(!candidates.length)break;
        let plan:RepairPlan;
        try{plan=await makeRepairPlan(candidates.map(i=>i.id),200);}catch(e){autoVerified=false;const reason=e instanceof Error?e.message:String(e);blockers.set(reason,{reason,count:candidates.length});break;}
        const ordinary=automaticChoices(plan.items.filter(i=>i.issue.rule!=='card-auto-layout'));
        // Typography and color changes can alter card geometry. Convert cards only after a fresh scan of those changes.
        const choices=ordinary.length?ordinary:await independentCardChoices(plan);
        const chosen=new Set(choices.map(c=>c.issueId));
        for(const item of plan.items) {
          if(chosen.has(item.issue.id)||!item.options.some(o=>o.automatic)) {
            attempted.add(item.issue.fingerprint);
            if(!chosen.has(item.issue.id)) {
              const reason=item.options.some(o=>o.action.kind==='candidate')?'多个颜色用途，请为相同问题选择一次目标':item.note;
              const previous=blockers.get(reason);blockers.set(reason,{reason,count:(previous?.count??0)+1});
            }
          }
        }
        if(choices.length){const previous:ScanResult=result;combined.entries.push(...(await applyRepairPlan(plan.id,choices,true)).entries);undoBatches++;if(result===previous){autoVerified=false;break;}}
        else if(result.issues.some(i=>!attempted.has(i.fingerprint)))continue;
        if(figma.currentPage.id!==plan.pageId)break;
      }
      const applied=combined.entries.filter(e=>e.status==='applied').length;
      const remaining=figma.currentPage.id===autoPage?result?.issues.length:undefined;
      const verified=autoVerified&&remaining!==undefined&&result?.complete===true;
      const message=applied?`已修复 ${applied} 项${remaining?`，剩余 ${remaining} 项待处理`:''}`:'检查完成，本次未修改；请查看未处理原因';
      figma.notify(message);
      post({type:'repair-complete',log:combined,automatic:true,blockers:[...blockers.values()],remaining,verified,undoBatches,verificationMessage:verified?undefined:figma.currentPage.id!==autoPage?'已切换页面，未完成复查':'部分图层读取失败，需重新检查'});
      }finally{autoRunning=false;pending=false;}
    } else if(msg.type==='cleanup-preview') {
      await previewCleanup(msg.scope);
    } else if(msg.type==='cleanup-apply') {
      await applyCleanup(msg.planId,msg.nodeIds);
    } else if (msg.type === 'scan') { scope=msg.scope; await scan(true); }
    else if (msg.type === 'cancel') { generation++; pending=false; }
    else if (msg.type === 'settings') {
      currentPlan=undefined;
      if (scanning) { generation++; pending=true; }
      settings=normalizeSettings(msg.settings); await figma.clientStorage.setAsync(storeKey,settings);
      post({ type:'settings-saved',settings });
      if (result) await scan();
    } else if (msg.type === 'locate') await locate(msg.nodeIds);
    else if(msg.type==='ignore-group') {
      const fingerprints=new Set(msg.fingerprints);const reason=msg.reason.trim().slice(0,240);
      if(reason&&result){for(const issue of result.issues)if(fingerprints.has(issue.fingerprint)) {ignored=ignored.filter(i=>i.fingerprint!==issue.fingerprint);ignored.push({fingerprint:issue.fingerprint,reason,at:new Date().toISOString()});}saveIgnored();sendResult();await sendRepairSummary();}
    }else if(msg.type==='restore-group') {
      const fingerprints=new Set(msg.fingerprints);ignored=ignored.filter(i=>!fingerprints.has(i.fingerprint));saveIgnored();sendResult();await sendRepairSummary();
    }else if (msg.type === 'ignore') {
      const issue = result?.issues.find(i => i.fingerprint === msg.fingerprint);
      if (issue && msg.reason.trim()) { ignored=ignored.filter(i=>i.fingerprint!==msg.fingerprint);ignored.push({ fingerprint:msg.fingerprint,reason:msg.reason.trim().slice(0,240),at:new Date().toISOString() });saveIgnored();sendResult();await sendRepairSummary(); }
    } else if (msg.type === 'restore') { ignored=ignored.filter(i=>i.fingerprint!==msg.fingerprint);saveIgnored();sendResult();await sendRepairSummary(); }
    else if (msg.type === 'clear-ignored') { ignored=[];saveIgnored();sendResult();await sendRepairSummary(); }
    else if (msg.type === 'candidates' || msg.type === 'apply') {
      const issue = result?.issues.find(i=>i.id===msg.issueId);
      if (!issue) throw new Error('问题已变化，请重新检查');
      const node = await figma.getNodeByIdAsync(issue.nodeId);
      if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT' || node.removed) throw new Error('图层已被删除');
      const fresh = lintNode(await createSnapshotReader()(node),settings).find(i=>i.fingerprint===issue.fingerprint);
      if (!fresh) throw new Error('图层属性已变化，请重新检查');
      const candidates = await findCandidates(fresh,node);
      if (msg.type === 'candidates') post({ type:'candidates',issueId:issue.id,candidates });
      else {
        const candidate=candidates.find(c=>c.id===msg.candidateId);
        if (!candidate) throw new Error('候选样式已变化，请重新匹配');
        const plan=await makeRepairPlan([issue.id]);
        const option=plan.items[0]?.options.find(o=>o.action.kind==='candidate'&&o.action.candidate.id===candidate.id);
        if(!option)throw new Error('候选已变化，请重新匹配');
        await applyRepairPlan(plan.id,[{issueId:issue.id,optionId:option.id}]);
      }
    } else if (msg.type === 'close') figma.closePlugin();
  } catch(e) { fail(e); }
};
figma.showUI(__html__, { width:400,height:680,themeColors:true });
export function normalizeSettings(input: Partial<Settings>): Settings {
  const output = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(output) as (keyof Settings)[]) {
    if (key === 'scale') output.scale = input.scale === 0.5 ? 0.5 : 1;
    else if (key === 'dpScale') output.dpScale = input.dpScale === 2 ? 2 : 1;
    else if (typeof input[key] === 'boolean') (output[key] as boolean) = input[key] as boolean;
  }
  return output;
}
