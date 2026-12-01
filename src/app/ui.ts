import { groupIssues, type IssueGroup } from '../shared/focus';
import { groupRepairItems } from '../shared/repair-groups';
import { repairConflict } from '../plugin/automatic';
import { DEFAULT_SETTINGS } from '../shared/types';
import type { Settings, ScanResult, Issue, FixCandidate, UIMessage, RepairPlan, RepairLog, CleanupPlan } from '../shared/types';
import { SPEC_URL, SPEC_TITLE, TYPOGRAPHY_SPEC, RADIUS_SPEC, LAYOUT_GUIDELINES, FEEDBACK_GUIDELINES, MANUAL_REVIEW, specPageUrl } from '../shared/spec';
import { makeCSV, makeReport } from './report';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const send = (message: UIMessage) => parent.postMessage({ pluginMessage:message },'*');
const escape = (s: unknown) => String(s ?? '').replace(/[&<>"']/g,c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!));
let settings: Settings = { ...DEFAULT_SETTINGS };
let result: ScanResult | undefined;
let filter = 'all', query = '', showingIgnored = false;
let focusOnly=true;
let groups:IssueGroup[]=[];
let visibleGroups:IssueGroup[]=[];
let visible: Issue[] = [];
let groupLimit=8;
let selectionState:{count:number;names:string[];changed:boolean}={count:0,names:[],changed:false};
let summaryState:{automatic:number;manual:number;review:number;automaticIssueIds?:string[];manualIssueIds?:string[];resultAt?:string}|undefined;
let mappingCount=0;
let retryingLibrary=false;
let libraryOperation=false;
let repairPreviewTotal=0;
let busy = false;
let dialogIssue: Issue | undefined;
let dialogMembers:Issue[]=[];
let dialogMode: 'ignore' | 'apply' = 'ignore';
let toastTimer: ReturnType<typeof setTimeout>;
let candidates: FixCandidate[] = [];
const selectedRepairs=new Set<string>();
let repairPlan:RepairPlan|undefined;
let previewRequest=0;
let activeRequest='';
let repairRunning=false;
let autoRunning=false;
let lastFeedback:{log:RepairLog;automatic:boolean;blockers:{reason:string;count:number}[];verified:boolean;verificationMessage?:string;undoBatches?:number}|undefined;
let cleanupPlan:CleanupPlan|undefined;
const cleanupDialog=$<HTMLDialogElement>('cleanup-dialog');
const repairDialog=$<HTMLDialogElement>('repair-dialog');
const dialog = $<HTMLDialogElement>('issue-dialog');
function toast(message: string) { $('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{$('toast').hidden=true;},5000); }
function setBusy(value: boolean) {
  busy=value;$('scan-progress').hidden=!value;$<HTMLButtonElement>('scan').disabled=value;$('cancel').hidden=!value||repairRunning||autoRunning;
  $<HTMLSelectElement>('scope').disabled=value;
  document.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>('#settings-form input,#settings-form select,#settings-form button').forEach(el=>el.disabled=value);
  document.querySelectorAll<HTMLButtonElement>('.issue-card button').forEach(b=>b.disabled=value);
  $<HTMLButtonElement>('cleanup').disabled=value;
  updateMainAction();
  $<HTMLButtonElement>('update-scope').disabled=value;
  $<HTMLButtonElement>('retry-library').disabled=value||retryingLibrary;
  $<HTMLButtonElement>('clear-mappings').disabled=value||!mappingCount;
  for (const id of ['sync-text-library','export-json','export-csv','repair-selected','select-visible']) $<HTMLButtonElement>(id).disabled=value;
  document.querySelectorAll<HTMLInputElement>('#repair-items .repair-option').forEach(input=>input.disabled=repairRunning);
  document.querySelectorAll<HTMLElement>('#repair-items [data-repair-id]').forEach(row=>{const enabled=row.querySelector<HTMLInputElement>('.repair-enabled');if(enabled)enabled.disabled=repairRunning||!row.querySelector('.repair-option');});
  syncResultControls();
}
function syncResultControls(){
  document.querySelectorAll<HTMLButtonElement>('[data-category],#show-open,#show-ignored,#load-more,.issue-card button').forEach(button=>button.disabled=busy);
  $<HTMLInputElement>('search').disabled=busy;$<HTMLInputElement>('focus-only').disabled=busy||showingIgnored;
  document.querySelectorAll<HTMLInputElement>('[data-repair-check]').forEach(input=>input.disabled=busy||showingIgnored);
  $<HTMLInputElement>('select-repairs').disabled=busy||showingIgnored||!visible.length;
  $('issue-panel').setAttribute('aria-busy',String(busy));
}
function currentSummary(){return result&&summaryState&&(!summaryState.resultAt||summaryState.resultAt===result.at)?summaryState:undefined;}
function updateMainAction(){
  const summary=currentSummary(),button=$<HTMLButtonElement>('auto-repair');button.disabled=busy;
  button.textContent=busy&&autoRunning?'修复中…':summary?.automatic?`修复 ${summary.automatic} 项`:summary?.manual?'选择修复目标':result&&summary?'重新检查':'检查并修复';
  $('action-hint').textContent=result&&summary?'修复后自动复查':'核对文字、圆角和团队样式。';
}
function renderScope(){
  const requested=$<HTMLSelectElement>('scope').value;
  $('selection-hint').textContent=result?`检查：${result.scopeNames.join('、')||result.pageName} · ${result.scanned} 个图层`:requested==='page'?'检查当前页面及其全部子图层':selectionState.count?`已选：${selectionState.names.join('、')||`${selectionState.count} 个图层`} · 包含子图层`:'在 Figma 中选择要交付的画板或图层';
  const changed=!!result&&(requested!==result.scope||(requested==='selection'&&selectionState.changed));
  $('update-scope').hidden=!changed;$('scope-change-note').hidden=!changed;
  $('scope-change-note').textContent=requested!==result?.scope?'范围选项已变化；更新后重新检查。':`当前选择已变化${selectionState.names.length?'：'+selectionState.names.join('、'):''}。修复仍使用上方已检查范围。`;
}
function renderRepairSummary(){
  const summary=currentSummary();$('repair-summary').hidden=!summary||!result;
  if(summary)$('repair-summary').innerHTML=`<span><b>${summary.automatic}</b> 项可直接修复</span><span><b>${summary.manual}</b> 组需选择</span><span><b>${summary.review}</b> 组仅提醒</span>`;
  updateMainAction();
}
function startScan(){
  if(busy)return;if(!Object.entries(settings).some(([key,v])=>['text','fill','stroke'].includes(key)&&v)&&!((settings.radius||settings.layout||settings.autoLayout)&&settings.checkSpec)){toast('请在检查设置中至少启用一项规则');return;}
  lastFeedback=undefined;summaryState=undefined;groupLimit=8;$('repair-feedback').hidden=true;$('repair-summary').hidden=true;setBusy(true);send({type:'scan',scope:$<HTMLSelectElement>('scope').value as 'page'|'selection'});
}
function invalidateSummary(){summaryState=undefined;$('repair-summary').hidden=true;setBusy(true);$('progress-text').textContent='正在更新修复数量…';}
function syncForm() {
  for (const [key,value] of Object.entries(settings)) {
    const el = document.querySelector<HTMLInputElement|HTMLSelectElement>(`[name="${key}"]`);
    if (!el) continue;
    if (el instanceof HTMLInputElement) el.checked=Boolean(value); else el.value=String(value);
  }
}
function renderSpec() {
  const { family, sizes, weights, price, textColors } = TYPOGRAPHY_SPEC;
  const radiusScale = ({ thresholds:[small, medium], values:[first, second, third] }: typeof RADIUS_SPEC.image) =>
    `≤${small} 用 R${first}，>${small} 至 ${medium} 用 R${second}，>${medium} 用 R${third}`;
  const rows = (items: readonly (readonly [string, string])[]) => items.map(([title, body]) =>
    `<p><b>${escape(title)}</b><br>${escape(body)}</p>`).join('');
  const heading = (page: Parameters<typeof specPageUrl>[0], label: string) =>
    `<div class="spec-heading"><h3>${label}</h3><a class="spec-section-link" href="${specPageUrl(page)}" target="_blank" rel="noopener noreferrer" aria-label="查看 Figma ${label}规范">查看源稿 ↗</a></div>`;
  $('spec-view').innerHTML = `
    <div class="section-title"><h2>${SPEC_TITLE}</h2><button data-tab="check">返回检查</button></div>
    <p class="hint">文字和圆角基于 750px 宽的 2× 设计稿。当前检查标尺 × ${settings.scale}。</p>
    ${heading('text', '文字 V1.8')}
    <div class="spec-values">
      <p><b>正文 · ${family} ${weights.join(' / ')}</b><br>字号 / 行高（px）${sizes.map(({size,lineHeight})=>`${size} / ${lineHeight}`).join(' · ')}</p>
      <p><b>价格数字 · ${price.family} ${price.style}</b><br>字号 ${price.sizes.join(' / ')}px，行高 100%。</p>
    </div>
    <div class="token-grid spec-text-colors">${textColors.map(({ label, hex })=>`<div class="token-item"><span class="token-swatch" style="background:${hex}"></span><div><strong>${label}</strong><small>${hex}</small></div></div>`).join('')}</div>
    ${heading('radius', '圆角 V5')}
    <div class="spec-values">
      <p><b>图片短边</b><br>${radiusScale(RADIUS_SPEC.image)}</p>
      <p><b>模块短边</b><br>${radiusScale(RADIUS_SPEC.module)}</p>
      <p><b>标签 / 选项高度</b><br>${radiusScale(RADIUS_SPEC.tag)}</p>
      <p><b>固定组件</b><br>按钮为高度一半，中心弹窗 R${RADIUS_SPEC.dialog}，Toast R${RADIUS_SPEC.toast}，半层和抽屉顶部 R${RADIUS_SPEC.sheetTop}、底部直角，列表卡片 R${RADIUS_SPEC.listCard}。</p>
      <p>优先复用标准组件，嵌套、贴边和裁切按设计意图核对。</p>
    </div>
    ${heading('grid', '栅格')}
    <div class="spec-values">${rows(LAYOUT_GUIDELINES)}</div>
    ${heading('feedback', '提示')}
    <div class="spec-values">${rows(FEEDBACK_GUIDELINES)}</div>
    <div class="spec-heading"><h3>人工核对清单</h3></div>
    <ul class="spec-values">${MANUAL_REVIEW.map(item=>`<li>${escape(item)}</li>`).join('')}</ul>
    <a class="spec-source" href="${SPEC_URL}" target="_blank" rel="noopener noreferrer">在 Figma 中打开基础规范 ↗</a>`;
  $<HTMLAnchorElement>('spec-link').href=SPEC_URL;
}
function render() {
  if (!result) return;
  const scrollTop=document.querySelector('main')!.scrollTop;
  $('welcome').hidden=true;$('results').hidden=false;
  groups=groupIssues(result.issues);
  const focus=groups.filter(g=>g.priority<5),review=groups.filter(g=>g.priority>=5);
  $('summary').className='summary'+(!result.complete?' partial':!groups.length?' good':'');
  $('summary').innerHTML=`<strong>${!result.complete?'部分图层读取失败，请重新检查':focus.length?`先处理 ${focus.length} 组重点问题`:review.length?'重点检查未发现问题':'当前范围未发现问题'}</strong><p>重点 ${focus.length} 组 · 待核对 ${review.length} 组 · 涉及 ${new Set(result.issues.map(i=>i.nodeId)).size} 个图层</p>`;
  $<HTMLInputElement>('focus-only').checked=focusOnly;
  const currentGroups=focusOnly?focus:groups;
  $('open-count').textContent=String(groups.length);$('ignored-count').textContent=String(groupIssues(result.ignored).length);
  $('show-open').classList.toggle('active',!showingIgnored);$('show-ignored').classList.toggle('active',showingIgnored);
  const source=showingIgnored?groupIssues(result.ignored):currentGroups;
  const searched=source.map(g=>({...g,members:g.members.filter(i=>!query||[i.nodeName,i.path,i.title,i.actual,i.expected].join(' ').toLowerCase().includes(query))})).filter(g=>g.members.length).map(g=>({...g,issue:g.members[0]}));
  document.querySelectorAll<HTMLButtonElement>('[data-category]').forEach(button=>{const key=button.dataset.category!,count=searched.filter(g=>key==='all'||g.issue.category===key).length;button.querySelector('span')!.textContent=String(count);button.classList.toggle('active',key===filter);button.setAttribute('aria-selected',String(key===filter));button.tabIndex=key===filter?0:-1;button.setAttribute('aria-label',`${key==='fill'?'颜色填充':button.firstChild!.textContent?.trim()}，${count} 组问题`);});
  $('issue-panel').setAttribute('aria-labelledby','category-'+filter);
  visibleGroups=searched.filter(g=>filter==='all'||g.issue.category===filter);
  $('category-count-hint').textContent=showingIgnored?'各类型显示已忽略的组数':`${focusOnly?'各类型仅统计重点问题':'各类型统计全部问题'}${query?' · 已按搜索筛选':''}`;
  visible=visibleGroups.flatMap(g=>g.members);
  for(const id of selectedRepairs)if(!result.issues.some(i=>i.id===id))selectedRepairs.delete(id);
  $('issue-list').innerHTML=visibleGroups.length?visibleGroups.slice(0,groupLimit).map(card).join(''):`<div class="empty-list">${showingIgnored?'此类型没有已忽略问题':result.issues.length?focusOnly?'此类型未发现重点问题<br>关闭「只看重点」可查看其他提醒':'此类型没有符合筛选的问题':'✓ 当前范围未发现问题'}</div>`;
  $('load-more').hidden=visibleGroups.length<=groupLimit;$('load-more').textContent=`再显示 ${Math.min(8,Math.max(0,visibleGroups.length-groupLimit))} 组 · 剩余 ${Math.max(0,visibleGroups.length-groupLimit)} 组`;
  $('scan-meta').textContent=`${result.scanned} 个图层 · ${(result.duration/1000).toFixed(1)} 秒`;
  const rules=[result.settings.text?'文字样式':'',result.settings.fill?'填充':'',result.settings.stroke?'描边':'',result.settings.radius&&result.settings.checkSpec?'圆角':'',result.settings.layout&&result.settings.checkSpec?'辅助布局核对':'',result.settings.layout&&result.settings.autoLayout&&result.settings.checkSpec?'辅助卡片布局':''].filter(Boolean).join(' / ')||'无';
  $('coverage').textContent=`检查范围：${result.scope==='page'?'当前页面':'选中图层'} · ${result.scopeNames.join('、')}。已启用：${rules}；${result.settings.checkSpec?'规范核对开启':'规范核对关闭'}；文字与圆角标尺 × ${result.settings.scale}。${result.notices.length?result.notices.join('；')+'。':''}栅格和提示按 Figma 源稿人工核对。`;
  $('footer-status').textContent=`${new Date(result.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} 已检查${result.settings.live?' · 自动复查已开启':''}`;
  updateRepairSelection();
  syncResultControls();
  renderScope();renderRepairSummary();document.querySelector('main')!.scrollTop=scrollTop;
  if(lastFeedback&&!autoRunning)renderFeedback();
}
function card(group:IssueGroup) {
  const i=group.issue;
  const layerCount=new Set(group.members.map(m=>m.nodeId)).size;
  const ignore=result?.ignored.find(j=>j.id===i.id)?.ignore;
  return `<article class="issue-card" data-id="${escape(group.id)}"><div class="issue-header">${!ignore?`<input type="checkbox" data-repair-check="${escape(group.id)}" aria-label="选择修复 ${escape(i.nodeName)} ${escape(i.title)}" ${group.members.every(m=>selectedRepairs.has(m.id))?'checked':''}>`:''}<h3>${escape(i.category==='radius'&&group.members.length>1?(i.rule==='radius-outside-spec'?'圆角不在规范中':'圆角变量需要核对'):i.title)}</h3><span class="severity-tag ${i.severity}">${i.severity==='error'?'修复':'核对'}</span></div><button class="layer-button" data-action="locate" title="${escape(i.path)}">${escape(i.nodeName)}${layerCount>1?` 等 ${layerCount} 个图层`:''} ↗</button><div class="group-reason">${escape(group.reason)}${group.members.length>1?` · 已合并 ${group.members.length} 项`:""}</div><div class="issue-value">${i.swatch?`<i class="swatch" style="background:${/^#[\da-f]{6}$/i.test(i.swatch)?i.swatch:'#fff'}"></i>`:''}${escape(i.actual)}</div><div class="issue-actions">${!ignore?'<button data-action="repair" class="repair-link">修复</button>':''}<button data-action="${ignore?'restore':'ignore'}">${ignore?'恢复':'忽略'}</button><details><summary>详情</summary><div class="issue-detail">${escape(i.path)}${i.start!==undefined?`<br>文字区间：第 ${i.start+1}–${i.end} 位`:''}<br>建议：${escape(i.expected)}${i.suggestions.length?`<br>可参考：${escape(i.suggestions.join('；'))}`:''}${ignore?`<br>忽略原因：${escape(ignore.reason)}`:''}${group.members.length>1?`<div class="group-layers">${[...new Map(group.members.map(m=>[m.nodeId,m])).values()].slice(0,100).map(m=>`<button data-action="member-locate" data-node="${escape(m.nodeId)}">${escape(m.nodeName)} ↗</button>`).join('')}</div>`:''}</div></details></div></article>`;
}
document.addEventListener('click',event=>{
  const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
  if(!button||button.classList.contains('active'))return;
  const target=button.dataset.tab;
  document.querySelectorAll<HTMLButtonElement>('.header-tools [data-tab]').forEach(tab=>{
    const current=tab.dataset.tab===target;
    tab.classList.toggle('active',current);
    if(current)tab.setAttribute('aria-current','page');
    else tab.removeAttribute('aria-current');
  });
  for(const tab of ['check','spec','settings'])$(tab+'-view').hidden=tab!==target;
  document.querySelector('main')!.scrollTop=0;
});
function selectCategory(key:string,focus=false){if(busy)return;filter=key;groupLimit=8;render();if(focus)$('category-'+key).focus();}
$('category-tabs').onclick=event=>{const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-category]');if(button)selectCategory(button.dataset.category!);};
$('category-tabs').onkeydown=event=>{if(busy)return;const tabs=Array.from(document.querySelectorAll<HTMLButtonElement>('[data-category]')),index=tabs.findIndex(tab=>tab===event.target);if(index<0)return;const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index-1+tabs.length)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:-1;if(next>=0){event.preventDefault();selectCategory(tabs[next].dataset.category!,true);}};
$<HTMLInputElement>('focus-only').onchange=event=>{if(busy||showingIgnored)return;focusOnly=(event.target as HTMLInputElement).checked;groupLimit=8;render();};
$<HTMLSelectElement>('scope').onchange=renderScope;
$('scan').onclick=startScan;$('update-scope').onclick=startScan;
$('load-more').onclick=()=>{if(busy)return;groupLimit+=8;render();};
$('cancel').onclick=()=>send({ type:'cancel' });
$('show-open').onclick=()=>{if(busy)return;showingIgnored=false;groupLimit=8;render();};$('show-ignored').onclick=()=>{if(busy)return;showingIgnored=true;groupLimit=8;render();};
$<HTMLInputElement>('search').oninput=e=>{if(busy)return;query=(e.target as HTMLInputElement).value.trim().toLowerCase();groupLimit=8;render();};

$('select-visible').onclick=()=>{if(visible.length)send({ type:'locate',nodeIds:visible.map(i=>i.nodeId) });else toast('当前筛选没有问题图层');};
$('issue-list').onclick=e=>{
  const button=(e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  const id=button?.closest<HTMLElement>('[data-id]')?.dataset.id;
  const group=visibleGroups.find(g=>g.id===id);const issue=group?.issue;if(!button||!issue)return;
  if(busy)return;
  if(button.dataset.action==='member-locate')send({type:'locate',nodeIds:[button.dataset.node!]});
  else if(button.dataset.action==='locate')send({ type:'locate',nodeIds:group!.members.map(i=>i.nodeId) });
  else if(button.dataset.action==='repair')openRepair(group!.members.map(i=>i.id));
  else if(button.dataset.action==='restore'){invalidateSummary();send({ type:'restore-group',fingerprints:group!.members.map(i=>i.fingerprint) });}
  else if(button.dataset.action==='ignore'){
    dialogIssue=issue;dialogMembers=group!.members;dialogMode='ignore';$('dialog-content').innerHTML=`<h3>忽略这组 ${dialogMembers.length} 项问题</h3><p>${escape(issue.nodeName)} · ${escape(issue.title)}<br>填写原因，便于在交付报告中说明。</p><textarea id="ignore-reason" placeholder="例如：活动插画专用颜色，已与研发确认" maxlength="240" required></textarea>`;$('dialog-submit').textContent='确认忽略';$<HTMLButtonElement>('dialog-submit').disabled=false;dialog.showModal();
  } else if(button.dataset.action==='match'){
    dialogIssue=issue;dialogMode='apply';$('dialog-content').innerHTML='<h3>匹配可用样式</h3><p>正在匹配本文件样式、变量与已启用的 ZHUAN 团队颜色库…</p>';$<HTMLButtonElement>('dialog-submit').disabled=true;$('dialog-submit').textContent='应用关联';dialog.showModal();send({ type:'candidates',issueId:issue.id });
  }
};
$('dialog-close').onclick=()=>dialog.close();
$<HTMLFormElement>('dialog-form').onsubmit=e=>{
  e.preventDefault();if(!dialogIssue)return;
  if(dialogMode==='ignore'){const reason=$<HTMLTextAreaElement>('ignore-reason').value.trim();if(!reason){toast('请填写忽略原因');return;}invalidateSummary();send({ type:'ignore-group',fingerprints:dialogMembers.map(i=>i.fingerprint),reason });}
  else{const selected=document.querySelector<HTMLInputElement>('input[name="candidate"]:checked');if(!selected)return;send({ type:'apply',issueId:dialogIssue.id,candidateId:selected.value });}
  dialog.close();
};
$<HTMLFormElement>('settings-form').onsubmit=e=>{e.preventDefault();if(busy)return;const data=new FormData(e.target as HTMLFormElement);const next={ ...settings };for(const key of Object.keys(next) as (keyof Settings)[]){if(key==='scale')next.scale=data.get(key)==='0.5'?0.5:1;else if(key==='dpScale')next.dpScale=data.get(key)==='2'?2:1;else (next[key] as boolean)=data.has(key);}setBusy(true);send({ type:'settings',settings:next });};
$('clear-ignored').onclick=()=>{if(busy)return;if(result)invalidateSummary();send({ type:'clear-ignored' });};
function download(content: string,type: string,extension: string) {
  const blob=new Blob([content],{type});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`转转设计检查-${new Date().toISOString().slice(0,10)}.${extension}`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function renderLibraryStatus(status:{color:{state:string;count:number;message?:string};text:{state:string;count:number;message?:string;sources?:string[]};at?:string}){
  const color=status.color,text=status.text;
  if(!libraryOperation){retryingLibrary=false;$('retry-library').textContent='重试';}$<HTMLButtonElement>('retry-library').disabled=busy||retryingLibrary;
  $('color-library-state').dataset.state=color.state;$('team-text-state').dataset.state=text.state;
  $('color-library-state').textContent=color.state==='connected'?`颜色已连接 · ${color.count}`:color.state==='cached'?`颜色已记住 · ${color.count}`:['error','unavailable'].includes(color.state)?'颜色读取失败':'颜色库未连接';
  $('team-text-state').textContent=['connected','ready'].includes(text.state)&&text.count?`文字已连接 · ${text.count}`:text.state==='cached'&&text.count?`文字已记住 · ${text.count}`:['error','unavailable'].includes(text.state)?'文字读取失败':'文字样式未读取';
  $('color-library-state').title=color.message??'';$('team-text-state').title=text.message??'';
  const help=[['missing','disabled'].includes(color.state)?'请先启用 zhuanzhuan Design 颜色库。':['error','unavailable'].includes(color.state)?color.message||'颜色库读取失败，请重试。':'',text.state==='empty'?'文字库首次使用：在本页应用一次团队文字样式，或在源库文件同步。':['error','unavailable'].includes(text.state)?text.message||'文字样式读取失败，请重试。':''].filter(Boolean).join(' ');
  $('library-help').hidden=!help;$('library-help').textContent=help;
  $('text-library-status').textContent=`${$('team-text-state').textContent}${text.sources?.length?' · '+text.sources.join('、'):''}${text.message?'。'+text.message:''}`;
}
$('export-json').onclick=()=>{if(result&&!busy)download(JSON.stringify(makeReport(result),null,2),'application/json;charset=utf-8','json');};
$('export-csv').onclick=()=>{if(result&&!busy)download(makeCSV(result),'text/csv;charset=utf-8','csv');};
window.addEventListener('message',event=>{
  // Figma's sandbox bridge can deliver messages with a null source in desktop.
  const m=event.data?.pluginMessage;if(!m||typeof m!=='object'||typeof m.type!=='string')return;
  if(m.type==='init'){settings=m.settings;syncForm();renderSpec();$('page-name').textContent=m.pageName;selectionState={count:m.count,names:m.names??[],changed:false};renderScope();}
  else if(m.type==='selection'){selectionState={count:m.count,names:m.names??[],changed:!!m.changed};renderScope();}
  else if(m.type==='library-status')renderLibraryStatus(m);
  else if(m.type==='repair-summary'){summaryState=m;if(currentSummary())setBusy(autoRunning||repairRunning||libraryOperation);renderRepairSummary();}
  else if(m.type==='mapping-status'){mappingCount=m.count;$('mapping-status').textContent=m.count?`已记住 ${m.count} 组修复选择`:'尚未记住手动选择';$<HTMLButtonElement>('clear-mappings').disabled=busy||!m.count;}
  else if(m.type==='scanning'){setBusy(true);$('progress-text').textContent=`正在检查 · 已读取 ${m.scanned} 个图层`;$('footer-status').textContent='检查中…';}
  else if(m.type==='result'){result=m.result;setBusy(autoRunning||repairRunning||libraryOperation||!currentSummary());$('progress-text').textContent='正在匹配可修复项目…';render();if(lastFeedback&&!autoRunning)renderFeedback();}
  else if(m.type==='auto-start'){autoRunning=true;lastFeedback=undefined;feedback('正在检查并修复，请稍候…');setBusy(true);}
  else if(m.type==='repair-plan'){setBusy(autoRunning||repairRunning);if(m.requestId===activeRequest&&repairDialog.open){repairPlan=m.plan;renderRepairPlan();}}
  else if(m.type==='repairing'){repairRunning=true;setBusy(true);$('progress-text').textContent=`正在修复 ${m.done} / ${m.total} 项`;$('repair-apply').textContent=`正在修复 ${m.done} / ${m.total}`;$<HTMLButtonElement>('repair-close').disabled=true;}
  else if(m.type==='planning'){setBusy(true);$('cancel').hidden=true;$('progress-text').textContent=m.label??`正在匹配 ${m.done??0} / ${m.total??0} 项…`;}
  else if(m.type==='auto-empty'){autoRunning=false;setBusy(false);feedback(m.message);}
  else if(m.type==='text-library-status'||m.type==='text-library-synced'){ $('text-library-status').textContent=m.count?`已记住 ${m.count} 个真实团队文字样式${m.sources?.length?' · '+m.sources.join('、'):''}`:'尚未读取到已发布的团队文字样式';if(m.type==='text-library-synced')toast(m.added?`已同步 ${m.added} 个团队文字样式`:'没有找到已发布的文字样式。请在团队库源文件中同步，或在本页先应用团队样式。');}
  else if(m.type==='library-retry-complete'){libraryOperation=false;retryingLibrary=false;$('retry-library').textContent='重试';setBusy(autoRunning||repairRunning);}
  else if(m.type==='cleanup-plan'){setBusy(false);if(cleanupDialog.open){cleanupPlan=m.plan;renderCleanup();}}
  else if(m.type==='cleaning'){repairRunning=true;setBusy(true);$('progress-text').textContent=`正在清理 ${m.done} / ${m.total} 个图层`;$<HTMLButtonElement>('cleanup-close').disabled=true;}
  else if(m.type==='cleanup-complete'){repairRunning=false;lastFeedback=undefined;$<HTMLButtonElement>('cleanup-close').disabled=false;cleanupDialog.close();setBusy(false);const deleted=m.entries.filter((e:{status:string})=>e.status==='deleted');const skipped=m.entries.length-deleted.length;feedback(`✓ 清理完成 · 已删除 ${deleted.length} 个图层${skipped?`，${skipped} 个因变化跳过`:''}。可使用 Figma 撤销恢复。`);}
  else if(m.type==='repair-complete'){autoRunning=false;repairRunning=false;$<HTMLButtonElement>('repair-close').disabled=false;repairDialog.close();setBusy(false);lastFeedback={log:m.log,automatic:!!m.automatic,blockers:m.blockers??[],verified:m.verified===true,verificationMessage:m.verificationMessage,undoBatches:m.undoBatches};renderFeedback();selectedRepairs.clear();updateRepairSelection();$('check-view').scrollIntoView({block:'start'});}
  else if(m.type==='settings-saved'){settings=m.settings;syncForm();renderSpec();setBusy(false);toast('设置已保存');}
  else if(m.type==='reset'){lastFeedback=undefined;summaryState=undefined;selectionState.changed=false;groupLimit=8;cleanupPlan=undefined;cleanupDialog.close();result=undefined;selectedRepairs.clear();repairPlan=undefined;repairDialog.close();$('repair-feedback').hidden=true;$('repair-summary').hidden=true;setBusy(autoRunning);$('results').hidden=true;$('welcome').hidden=false;$('page-name').textContent=m.pageName;renderScope();toast('已切换页面，请重新选择检查范围');}
  else if(m.type==='cancelled'){autoRunning=false;setBusy(false);if(result)render();toast('已取消，本次未完成的结果没有替换上一份报告');}
  else if(m.type==='error'){autoRunning=false;repairRunning=false;retryingLibrary=false;libraryOperation=false;$('retry-library').textContent='重试';$<HTMLButtonElement>('cleanup-close').disabled=false;$<HTMLButtonElement>('repair-close').disabled=false;syncRepairApply();syncCleanup();setBusy(false);if(result)render();feedback('操作未完成：'+m.message);
    if(cleanupDialog.open||repairDialog.open){const host=$(cleanupDialog.open?'cleanup-items':'repair-items');host.querySelector('.operation-error')?.remove();host.insertAdjacentHTML('afterbegin',`<div class="note operation-error" role="alert">${escape(m.message)}</div>`);}
    else toast(m.message);}
  else if(m.type==='candidates'&&dialogIssue?.id===m.issueId){
    candidates=m.candidates;$('dialog-content').innerHTML=`<h3>匹配可用样式</h3><p>本文件候选按实际值匹配；团队颜色变量按规范快照列出，应用前再次核对当前模式值。请选择符合用途的候选，应用后可用 Figma 撤销恢复。</p>${candidates.length?candidates.map((c,index)=>`<label class="candidate-label"><input type="radio" name="candidate" value="${escape(c.id)}" ${index===0?'checked':''}><span>${escape(c.name)}<br><small>${c.remote?'已启用团队库 · 应用时导入':c.kind==='textStyle'?'文字样式':c.kind==='paintStyle'?'颜色样式':'颜色变量'}</small></span></label>`).join(''):'<div class="note">没有找到同值候选。请确认已启用 ZHUAN 团队库，或在 Figma 右侧面板选择适用样式。</div>'}`;$<HTMLButtonElement>('dialog-submit').disabled=!candidates.length;
  }
});
function updateRepairSelection() {
  $('repair-count').textContent=String(selectedRepairs.size);
  $('repair-selected').hidden=!selectedRepairs.size;
  $<HTMLButtonElement>('repair-selected').disabled=busy||showingIgnored||!selectedRepairs.size;
  const check=$<HTMLInputElement>('select-repairs');
  check.disabled=busy||showingIgnored||!visible.length;
  check.checked=!!visible.length&&visible.every(i=>selectedRepairs.has(i.id));
  check.indeterminate=!check.checked&&visible.some(i=>selectedRepairs.has(i.id));
}
$('issue-list').addEventListener('change',event=>{const input=event.target as HTMLInputElement;const id=input.dataset.repairCheck;if(!id)return;const members=visibleGroups.find(g=>g.id===id)?.members??[];members.forEach(i=>input.checked?selectedRepairs.add(i.id):selectedRepairs.delete(i.id));updateRepairSelection();});
$<HTMLInputElement>('select-repairs').onchange=event=>{const checked=(event.target as HTMLInputElement).checked;visible.forEach(i=>checked?selectedRepairs.add(i.id):selectedRepairs.delete(i.id));render();};
$('repair-selected').onclick=()=>openRepair([...selectedRepairs]);
function openRepair(ids:string[]) {
  if(busy||repairRunning)return;
  repairPreviewTotal=ids.length;
  if(ids.length>100){toast('本批先预览前 100 项，完成后可继续修复');ids=ids.slice(0,100);}
  repairPlan=undefined;activeRequest=String(++previewRequest);
  $('repair-items').innerHTML='<div class="note">正在读取图层并生成修复选项…</div>';
  $<HTMLInputElement>('auto-repairs').checked=false;
  $<HTMLButtonElement>('repair-apply').disabled=true;
  if(!repairDialog.open)repairDialog.showModal();
  send({type:'repair-preview',issueIds:ids,requestId:activeRequest});
}
function renderRepairPlan() {
  if(!repairPlan)return;
  $('repair-batch-hint').textContent=repairPreviewTotal>100?`本批 ${repairPlan.items.length} / 共 ${repairPreviewTotal} 项；完成后继续处理剩余。相同问题只需选择一次。`:'相同问题只需选择一次，修改后自动复查。';
  $('repair-items').innerHTML=groupRepairItems(repairPlan.items).map(({item,members},index)=>{
    const automatic=item.options.find(o=>o.automatic);
    return `<article class="repair-item" data-repair-id="${escape(item.issue.id)}"><label class="repair-item-title"><input class="repair-enabled" type="checkbox" ${automatic?'checked':''} ${item.options.length?'':'disabled'}><strong>${escape(item.issue.nodeName)}${members.length>1?` 等 ${members.length} 项`:''}</strong></label><div class="repair-before">${escape(item.issue.actual)}</div><details class="repair-options" ${automatic?'':'open'}><summary>${automatic?'关联：'+escape(automatic.label):'选择这组问题的目标'}</summary><div class="repair-option-list">${item.options.map(option=>`<label class="repair-radio"><input type="radio" class="repair-option" name="repair-${index}" value="${escape(option.id)}" ${automatic?.id===option.id?'checked':''}><span>${escape(option.label)}${option.recommended?' · 参考值':''}</span></label>`).join('')||(item.issue.category==='layout'||item.issue.rule==='line-height-outside-spec'?'<span>需在 Figma 面板人工调整</span>':'<span>没有可用修复目标</span>')}</div></details><div class="repair-detail">${escape(automatic?.detail??'')}</div><div class="repair-note">${escape(item.note)}</div></article>`;
  }).join('')||'<div class="note">所选问题已变化，请重新检查。</div>';
  syncRepairApply();
}
function repairChoices() {
  const groups=groupRepairItems(repairPlan?.items??[]);
  const choices=Array.from(document.querySelectorAll<HTMLElement>('[data-repair-id]')).flatMap(row=>{
    const enabled=row.querySelector<HTMLInputElement>('.repair-enabled')!.checked;
    const optionId=row.querySelector<HTMLInputElement>('.repair-option:checked')?.value;
    return enabled&&optionId?(groups.find(g=>g.id===row.dataset.repairId)?.members??[]).map(item=>({issueId:item.issue.id,optionId})):[];
  });
  const selected:{item:NonNullable<typeof repairPlan>['items'][number];option:NonNullable<typeof repairPlan>['items'][number]['options'][number]}[]=[];
  return choices.filter(choice=>{
    const item=repairPlan?.items.find(i=>i.issue.id===choice.issueId),option=item?.options.find(o=>o.id===choice.optionId);
    if(!item||!option||selected.some(other=>repairConflict(other,{item,option})))return false;
    selected.push({item,option});return true;
  });
}
function syncRepairApply() {
  const choices=repairChoices();let conflict=false;
  const targets=new Set<string>();
  for(const choice of choices){const item=repairPlan?.items.find(i=>i.issue.id===choice.issueId);if(item){if(targets.has(item.target))conflict=true;targets.add(item.target);}}
  $<HTMLButtonElement>('repair-apply').disabled=repairRunning||!choices.length||conflict;
  $('repair-apply').textContent=conflict?'同一属性请只选一个目标':`应用 ${choices.length} 项修复`;
}
$('repair-items').addEventListener('change',event=>{
  const target=event.target as HTMLInputElement|HTMLSelectElement;
  const row=target.closest<HTMLElement>('[data-repair-id]');if(!row)return;
  const item=repairPlan?.items.find(i=>i.issue.id===row.dataset.repairId);
  const select=row.querySelector<HTMLInputElement>('.repair-option:checked');
  if(target.classList.contains('repair-option'))row.querySelector<HTMLInputElement>('.repair-enabled')!.checked=!!select;
  const option=item?.options.find(o=>o.id===select?.value);
  row.querySelector('.repair-detail')!.textContent=option?.detail??'';
  if(option){row.querySelector('summary')!.textContent='修改为：'+option.label;row.querySelector<HTMLDetailsElement>('details')!.open=false;}
  syncRepairApply();
});
$<HTMLInputElement>('auto-repairs').onchange=event=>{
  const checked=(event.target as HTMLInputElement).checked;
  const occupied=new Set<string>();
  document.querySelectorAll<HTMLElement>('[data-repair-id]').forEach(row=>{
    const item=repairPlan?.items.find(i=>i.issue.id===row.dataset.repairId);
    const automatic=item?.options.find(o=>o.automatic);
    if(!item||!automatic||occupied.has(item.target))return;
    occupied.add(item.target);
    row.querySelectorAll<HTMLInputElement>('.repair-option').forEach(input=>input.checked=checked&&input.value===automatic.id);
    row.querySelector<HTMLInputElement>('.repair-enabled')!.checked=checked;
    row.querySelector('.repair-detail')!.textContent=checked?automatic.detail:'';
    row.querySelector('summary')!.textContent=checked?'修改为：'+automatic.label:'选择修改目标';
  });syncRepairApply();
};
$('repair-close').onclick=()=>{if(!repairRunning){activeRequest='';repairDialog.close();}};
repairDialog.addEventListener('cancel',event=>{if(repairRunning)event.preventDefault();else activeRequest='';});
$('repair-apply').onclick=()=>{if(!repairPlan||repairRunning)return;const choices=repairChoices();if(!choices.length)return;repairRunning=true;syncRepairApply();$<HTMLButtonElement>('repair-close').disabled=true;send({type:'repair-apply',planId:repairPlan.id,choices});};
function renderFeedback() {
  if(!lastFeedback)return;
  const {log,automatic,blockers,verified,verificationMessage,undoBatches}=lastFeedback;
  const applied=log.entries.filter(e=>e.status==='applied').length;
  const rejected=log.entries.filter(e=>e.status!=='applied');
  const teamText=log.entries.filter(e=>e.status==='applied'&&e.association==='teamText').length;
  const teamColor=log.entries.filter(e=>e.status==='applied'&&e.association==='teamColor').length;
  const remaining=result?groupIssues(result.issues).length:undefined;
  $('repair-feedback').hidden=false;
  $('repair-feedback').dataset.state=applied?'success':'neutral';
  $('repair-feedback').innerHTML=`<strong>${applied?`✓ 已修复 ${applied} 项`:'检查完成 · 本次未修改'}</strong>${applied?`<div class="feedback-counts">已关联团队文字 ${teamText} 项 · 颜色 ${teamColor} 项${applied-teamText-teamColor?`<br>其他调整 ${applied-teamText-teamColor} 项`:''}</div>`:''}<div>${verified?`已复查${remaining===undefined?'':` · ${remaining} 组待处理`}`:escape(verificationMessage??'本次复查未完成，请重新检查')}${rejected.length?` · ${rejected.length} 项未完成`:''}</div>${applied?`<div class="feedback-undo">${undoBatches&&undoBatches>1?`连续修改 ${undoBatches} 批，可在 Figma 中逐批撤销。`:'可在 Figma 中撤销本次修改。'}</div>`:''}<div class="feedback-actions">${remaining?'<button type="button" data-feedback-action="remaining">查看剩余问题</button>':''}${applied?'<button type="button" data-feedback-action="locate">定位修改图层</button>':''}</div>${log.entries.length?`<details><summary>修改明细</summary>${log.entries.map(e=>`<div>${e.status==='applied'?'✓':'!'} <button type="button" class="feedback-layer" data-feedback-node="${escape(e.nodeId)}">${escape(e.nodeName)} ↗</button>：${escape(e.before)} → ${escape(e.after)}${e.message?` · ${escape(e.message)}`:''}</div>`).join('')}</details>`:''}${blockers.length?`<details ${!applied?'open':''}><summary>未处理原因</summary>${blockers.map(b=>`<div>${b.count} 项：${escape(b.reason)}</div>`).join('')}</details>`:''}`;
  $('footer-status').textContent=verified?'检查完成 · 已复查':verificationMessage??'本次复查未完成，请重新检查';
}
$('repair-feedback').onclick=event=>{
  const button=(event.target as HTMLElement).closest<HTMLButtonElement>('button');if(!button||busy)return;
  if(button.dataset.feedbackNode)send({type:'locate',nodeIds:[button.dataset.feedbackNode]});
  else if(button.dataset.feedbackAction==='locate')send({type:'locate',nodeIds:[...new Set(lastFeedback?.log.entries.filter(e=>e.status==='applied').map(e=>e.nodeId)??[])]});
  else if(button.dataset.feedbackAction==='remaining'){focusOnly=false;showingIgnored=false;query='';filter='all';groupLimit=8;$<HTMLInputElement>('search').value='';render();$('issue-list').scrollIntoView({block:'start',behavior:'smooth'});}
};
function feedback(message:string) {lastFeedback=undefined;$('repair-feedback').hidden=false;$('repair-feedback').dataset.state=message.startsWith('操作未完成')?'error':message.startsWith('✓')?'success':'neutral';$('repair-feedback').textContent=message;$('footer-status').textContent=message.startsWith('操作未完成')?'操作未完成':message.startsWith('✓')?'操作完成':'正在处理…';}
$('auto-repair').onclick=()=>{
  if(busy)return;const summary=currentSummary();
  if(result&&summary&&!summary.automatic){if(summary.manual){openRepair(summary.manualIssueIds??groups.filter(g=>g.priority<5).flatMap(g=>g.members.map(i=>i.id)));}else startScan();return;}
  autoRunning=true;setBusy(true);$('cancel').hidden=true;
  send(result?{type:'auto-repair'}:{type:'auto-repair',scope:$<HTMLSelectElement>('scope').value as 'page'|'selection'});
};
$('cleanup').onclick=()=>{
  if(busy)return;cleanupPlan=undefined;$('cleanup-items').innerHTML='<div class="note">正在查找可清理图层…</div>';
  $('cleanup-range').textContent=`范围：${result?.scopeNames.join('、')||( $<HTMLSelectElement>('scope').value==='page'?'当前页面':selectionState.names.join('、')||'当前选中图层')}`;
  $('cleanup-meta').textContent='';$<HTMLButtonElement>('cleanup-apply').disabled=true;$<HTMLInputElement>('cleanup-all').checked=true;
  cleanupDialog.showModal();setBusy(true);$('cancel').hidden=true;$('progress-text').textContent='正在查找可清理图层…';send({type:'cleanup-preview',scope:result?.scope??$<HTMLSelectElement>('scope').value as 'page'|'selection'});
};
function renderCleanup() {
  if(!cleanupPlan)return;
  const reasons=['空文字','空分组','隐藏图层'] as const;
  $('cleanup-meta').textContent=`${reasons.map(reason=>`${reason} ${cleanupPlan!.items.filter(i=>i.reason===reason).length}`).join(' · ')}。检查 ${cleanupPlan.scanned} 个图层，保留 ${cleanupPlan.protected} 个因组件、锁定或引用受保护的候选。`;
  $('cleanup-items').innerHTML=reasons.map(reason=>{
    const items=cleanupPlan!.items.filter(item=>item.reason===reason);if(!items.length)return '';
    return `<section class="cleanup-category"><label class="cleanup-category-title"><input type="checkbox" data-cleanup-category="${reason}" checked><strong>${reason}</strong><span>${items.length} 个</span></label>${reason==='隐藏图层'?'<p class="hint">可能包含备用方案，可取消这类清理。</p>':''}${items.map(item=>`<div class="cleanup-item"><input type="checkbox" data-cleanup-id="${escape(item.id)}" data-cleanup-reason="${reason}" aria-label="删除 ${escape(item.name)}" checked><span><strong>${escape(item.name)}</strong><small>${item.descendants?`含 ${item.descendants} 个子图层`:'仅此图层'}</small><small class="cleanup-path" title="${escape(item.path)}">${escape(item.path)}</small></span><button type="button" data-cleanup-locate="${escape(item.id)}">定位</button></div>`).join('')}</section>`;
  }).join('')||'<div class="empty-list">没有可清理的图层</div>';
  syncCleanup();
}
function cleanupIds() {return Array.from(document.querySelectorAll<HTMLInputElement>('[data-cleanup-id]:checked')).map(i=>i.dataset.cleanupId!);}
function syncCleanup() {
  const count=cleanupIds().length;$('cleanup-apply').textContent=`删除 ${count} 个图层`;$<HTMLButtonElement>('cleanup-apply').disabled=repairRunning||!count;
  const all=$<HTMLInputElement>('cleanup-all');all.disabled=!cleanupPlan?.items.length;all.checked=!!count&&count===cleanupPlan?.items.length;all.indeterminate=!!count&&!all.checked;
  document.querySelectorAll<HTMLInputElement>('[data-cleanup-category]').forEach(input=>{const items=Array.from(document.querySelectorAll<HTMLInputElement>('[data-cleanup-id]')).filter(item=>item.dataset.cleanupReason===input.dataset.cleanupCategory);input.checked=items.every(i=>i.checked);input.indeterminate=!input.checked&&items.some(i=>i.checked);input.disabled=repairRunning;});
  document.querySelectorAll<HTMLInputElement>('[data-cleanup-id]').forEach(input=>input.disabled=repairRunning);
  all.disabled=repairRunning||!cleanupPlan?.items.length;
}
$('cleanup-items').addEventListener('change',event=>{const input=event.target as HTMLInputElement;if(input.dataset.cleanupCategory)document.querySelectorAll<HTMLInputElement>('[data-cleanup-id]').forEach(item=>{if(item.dataset.cleanupReason===input.dataset.cleanupCategory)item.checked=input.checked;});syncCleanup();});
$('cleanup-items').onclick=event=>{const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-cleanup-locate]');if(button){event.preventDefault();if(!busy)send({type:'locate',nodeIds:[button.dataset.cleanupLocate!]});}};
$<HTMLInputElement>('cleanup-all').onchange=event=>{const checked=(event.target as HTMLInputElement).checked;document.querySelectorAll<HTMLInputElement>('[data-cleanup-id]').forEach(i=>i.checked=checked);syncCleanup();};
$('cleanup-close').onclick=()=>{if(!repairRunning)cleanupDialog.close();};
cleanupDialog.addEventListener('cancel',event=>{if(repairRunning)event.preventDefault();});
$('cleanup-apply').onclick=()=>{if(!cleanupPlan||repairRunning)return;const ids=cleanupIds();if(!ids.length)return;repairRunning=true;syncCleanup();$<HTMLButtonElement>('cleanup-close').disabled=true;send({type:'cleanup-apply',planId:cleanupPlan.id,nodeIds:ids});};
$('sync-text-library').onclick=()=>{if(!busy){libraryOperation=true;setBusy(true);send({type:'sync-text-library'});}};
$('retry-library').onclick=()=>{if(busy||retryingLibrary)return;retryingLibrary=true;libraryOperation=true;setBusy(true);$('retry-library').textContent='读取中…';send({type:'retry-library'});};
$('clear-mappings').onclick=()=>{if(!busy&&mappingCount){if(result)invalidateSummary();send({type:'clear-mappings'});}};
renderSpec();syncForm();send({ type:'ready' });
