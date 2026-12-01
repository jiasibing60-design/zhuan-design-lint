import test from 'node:test';
import assert from 'node:assert/strict';
import {inferCardLayout,cardLayoutIssue,cardLayoutGuard,prepareCardLayout} from '../src/plugin/auto-layout';
import {DEFAULT_SETTINGS} from '../src/shared/types';

const cardLayoutSettings = {...DEFAULT_SETTINGS, layout:true, autoLayout:true};

/** Small layout-engine mock: enforces HUG/FILL applicability and recalculates text wrapping, flow and parent HUG size. */
function child(id:string,x:number,y:number,width:number,height:number,type='TEXT'):any {
  const n:any={id,name:id,type,x,y,width,height,visible:true,locked:false,rotation:0,parent:null,layoutPositioning:'AUTO',layoutGrow:0,layoutAlign:'INHERIT',textAutoResize:'NONE',textTruncation:'DISABLED',maxLines:null,hasMissingFont:false,characters:id.repeat(24),constraints:{horizontal:'MIN',vertical:'MIN'},boundVariables:{},getStyledTextSegments:()=>[{start:0,end:24,characters:id.repeat(24),fontName:{family:'PingFang SC',style:'Regular'},fontSize:24,lineHeight:{unit:'PIXELS',value:32}}],resizeWithoutConstraints(w:number,h:number){this.width=w;this.height=h;this.parent?.reflow();}};
  const p=n;
  for(const axis of ['Horizontal','Vertical'])Object.defineProperty(n,'layoutSizing'+axis,{enumerable:true,get(){const parent=p.parent,vertical=parent?.layoutMode==='VERTICAL';if(parent?.layoutMode!=='NONE'&&p.layoutPositioning==='AUTO'&&(axis==='Horizontal'?vertical?p.layoutAlign==='STRETCH':p.layoutGrow===1:vertical?p.layoutGrow===1:p.layoutAlign==='STRETCH'))return 'FILL';return axis==='Vertical'&&p.type==='TEXT'&&p.textAutoResize==='HEIGHT'?'HUG':'FIXED';},set(value:string){const parent=p.parent,vertical=parent?.layoutMode==='VERTICAL';if(value==='FILL'){if(!parent||parent.layoutMode==='NONE'||p.layoutPositioning!=='AUTO')throw Error('FILL invalid');if(axis==='Horizontal'?(vertical):!vertical)p.layoutAlign='STRETCH';else p.layoutGrow=1;}else if(value==='HUG'){if(p.type!=='TEXT')throw Error('HUG invalid for fixed shape');if(axis==='Vertical')p.textAutoResize='HEIGHT';}else {if(parent&&parent.layoutMode!=='NONE'){if(axis==='Horizontal'?vertical:!vertical)p.layoutAlign='INHERIT';else p.layoutGrow=0;}}parent?.reflow();}});
  return n;
}
function card() {
  const n:any={id:'card',name:'商品卡片',type:'FRAME',parent:{id:'page',type:'PAGE',name:'Page'},layoutMode:'NONE',x:0,y:0,width:320,height:105,visible:true,locked:false,children:[child('a',15,15,290,24),child('b',15,46,290,44)],fills:[],layoutGrow:0,layoutAlign:'INHERIT',primaryAxisSizingMode:'FIXED',counterAxisSizingMode:'FIXED',primaryAxisAlignItems:'CENTER',counterAxisAlignItems:'MAX',itemSpacing:11,paddingTop:3,paddingRight:5,paddingBottom:7,paddingLeft:9,layoutWrap:'WRAP',counterAxisSpacing:5,counterAxisAlignContent:'SPACE_BETWEEN',strokesIncludedInLayout:true,itemReverseZIndex:true,boundVariables:{},insertChild(i:number,c:any){this.children=this.children.filter((v:any)=>v!==c);this.children.splice(i,0,c);c.parent=this;this.reflow();},resizeWithoutConstraints(w:number,h:number){this.width=w;this.height=h;this.reflow();},reflowing:false,reflow(){if(this.reflowing||this.layoutMode==='NONE')return;this.reflowing=true;try{const vertical=this.layoutMode==='VERTICAL',flow=this.children.filter((c:any)=>c.visible&&c.layoutPositioning==='AUTO');const available=Math.max(.01,this.width-this.paddingLeft-this.paddingRight);if(vertical)for(const c of flow)if(c.layoutSizingHorizontal==='FILL')c.width=available;else{}else for(const c of flow)if(c.layoutSizingHorizontal==='FILL')c.width=Math.max(.01,available-flow.filter((v:any)=>v!==c).reduce((sum:number,v:any)=>sum+v.width,0)-Math.max(0,flow.length-1)*this.itemSpacing);for(const c of flow)if(c.type==='TEXT'&&c.textAutoResize==='HEIGHT')c.height=Math.max(1,Math.ceil(c.characters.length*10/c.width))*20;let cursor=vertical?this.paddingTop:this.paddingLeft;for(const c of flow){if(vertical){c.y=cursor;c.x=this.counterAxisAlignItems==='CENTER'?this.paddingLeft+(available-c.width)/2:this.counterAxisAlignItems==='MAX'?this.width-this.paddingRight-c.width:this.paddingLeft;cursor+=c.height+this.itemSpacing;}else{c.x=cursor;c.y=this.paddingTop;cursor+=c.width+this.itemSpacing;}}if(vertical&&this.primaryAxisSizingMode==='AUTO')this.height=this.paddingTop+this.paddingBottom+flow.reduce((sum:number,c:any)=>sum+c.height,0)+Math.max(0,flow.length-1)*this.itemSpacing;if(!vertical&&this.counterAxisSizingMode==='AUTO')this.height=this.paddingTop+this.paddingBottom+Math.max(0,...flow.map((c:any)=>c.height));}finally{this.reflowing=false;}}};
  for(const c of n.children)c.parent=n;
  for(const axis of ['Horizontal','Vertical'])Object.defineProperty(n,'layoutSizing'+axis,{enumerable:true,get(){return (axis==='Horizontal'?(this.layoutMode==='HORIZONTAL'?this.primaryAxisSizingMode:this.counterAxisSizingMode):(this.layoutMode==='VERTICAL'?this.primaryAxisSizingMode:this.counterAxisSizingMode))==='AUTO'?'HUG':'FIXED';},set(value:string){if(value==='FILL'&&!this.parent?.layoutMode)throw Error('frame FILL invalid');const field=axis==='Horizontal'?(this.layoutMode==='HORIZONTAL'?'primaryAxisSizingMode':'counterAxisSizingMode'):(this.layoutMode==='VERTICAL'?'primaryAxisSizingMode':'counterAxisSizingMode');this[field]=value==='HUG'?'AUTO':'FIXED';this.reflow();}});
  let loads=0;(globalThis as any).figma={loadFontAsync:async()=>{loads++;}};
  n.fontLoads=()=>loads;
  return n;
}
function attach(n:any,children:any[]) {n.children=children;for(const c of children)c.parent=n;return n;}
test('纵排卡片先加载字体，内边距间距归4dp，文字FILL+HUG实际重排且恢复原属性',async()=>{
  const n=card(),before=cardLayoutGuard(n),p=inferCardLayout(n,cardLayoutSettings).plan!;assert.equal(p.direction,'VERTICAL');assert.equal(p.gap,8);assert.equal(p.padding.left,16);assert.equal(p.fillIds.length,2);
  const prepared=await prepareCardLayout(n,cardLayoutSettings);assert.equal(n.fontLoads(),1);await prepared.execute();await prepared.verify();assert.equal(n.layoutMode,'VERTICAL');assert.equal(n.children[0].width,288);assert.equal(n.children[0].layoutSizingVertical,'HUG');assert.equal(n.children[0].textAutoResize,'HEIGHT');assert.equal(n.height,80);assert.equal(n.strokesIncludedInLayout,false);
  n.resizeWithoutConstraints(160,n.height);assert.equal(n.children[0].width,128);assert.equal(n.children[0].height,40);assert.equal(n.height,120);
  await prepared.rollback();assert.equal(cardLayoutGuard(n),before);
});
test('组件祖先/后代、蒙版、锁定、越界、普通分组与截断文字不自动转换',()=>{
  let n=card();n.children[1].y=20;assert.ok(inferCardLayout(n,cardLayoutSettings).reason);n=card();n.parent={type:'INSTANCE'};assert.equal(inferCardLayout(n,cardLayoutSettings).candidate,false);
  for(const mutation of [(n:any)=>n.children[0].isMask=true,(n:any)=>n.children[1].x=-5,(n:any)=>n.children[0].locked=true,(n:any)=>n.children[0].type='INSTANCE',(n:any)=>n.children[0].type='GROUP',(n:any)=>n.children[0].textTruncation='ENDING',(n:any)=>n.children[0].hasMissingFont=true,(n:any)=>n.children[0].targetAspectRatio={x:1,y:1}]){n=card();mutation(n);assert.ok(inferCardLayout(n,cardLayoutSettings).reason);}
  n=card();n.type='GROUP';assert.equal(inferCardLayout(n,cardLayoutSettings).candidate,false);
});
test('横排图文卡片仅文字填充、图片保持固定尺寸；已有自动布局和关闭设置不重复处理',async()=>{
  const n=attach(card(),[child('icon',16,16,48,48,'RECTANGLE'),child('text',72,16,232,48)]);assert.equal(inferCardLayout(n,cardLayoutSettings).plan?.direction,'HORIZONTAL');assert.ok(cardLayoutIssue(n,cardLayoutSettings));const before=cardLayoutGuard(n),prepared=await prepareCardLayout(n,cardLayoutSettings);await prepared.execute();await prepared.verify();assert.equal(n.children[0].layoutSizingVertical,'FIXED');assert.equal(n.children[0].width,48);assert.equal(n.children[1].layoutSizingHorizontal,'FILL');assert.equal(n.children[1].width,232);await prepared.rollback();assert.equal(cardLayoutGuard(n),before);
  n.layoutMode='HORIZONTAL';assert.equal(cardLayoutIssue(n,cardLayoutSettings),undefined);
  n.layoutMode='NONE';
  assert.deepEqual(inferCardLayout(n,DEFAULT_SETTINGS),{candidate:false});
  assert.equal(cardLayoutIssue(n,DEFAULT_SETTINGS),undefined);
});
test('底部背景ABSOLUTE随HUG高度更新，隐藏层维持原堆叠位置与尺寸，回滚完整恢复',async()=>{
  const n=card(),back=child('background',0,0,320,105,'RECTANGLE'),hidden=child('hidden',22,37,50,10,'RECTANGLE');hidden.visible=false;attach(n,[back,n.children[1],hidden,n.children[0]]);
  const before=cardLayoutGuard(n),prepared=await prepareCardLayout(n,cardLayoutSettings);await prepared.execute();await prepared.verify();assert.deepEqual(n.children.map((c:any)=>c.id),['background','a','hidden','b']);assert.equal(back.layoutPositioning,'ABSOLUTE');assert.equal(back.height,n.height);assert.deepEqual(back.constraints,{horizontal:'STRETCH',vertical:'STRETCH'});assert.equal(hidden.width,50);assert.equal(hidden.y,37);await prepared.rollback();assert.equal(cardLayoutGuard(n),before);
});
test('覆盖内容的满尺寸图层不当背景；普通固定图形不设置HUG或FILL',async()=>{
  const n=card(),overlay=child('overlay',0,0,320,105,'RECTANGLE');attach(n,[...n.children,overlay]);assert.ok(inferCardLayout(n,cardLayoutSettings).reason?.includes('覆盖'));
  const fixed=attach(card(),[child('image',15,15,290,24,'RECTANGLE'),child('caption',15,46,290,44)]),prepared=await prepareCardLayout(fixed,cardLayoutSettings);assert.deepEqual(inferCardLayout(fixed,cardLayoutSettings).plan!.fillIds,['caption']);await prepared.execute();await prepared.verify();assert.equal(fixed.children[0].width,290);assert.equal(fixed.children[0].layoutSizingVertical,'FIXED');
});
test('准备阶段字体加载失败或内容改变不写属性；执行后实际sizing没生效不能算完成',async()=>{
  let n=card(),before=cardLayoutGuard(n);(globalThis as any).figma.loadFontAsync=async()=>{throw Error('missing font');};await assert.rejects(()=>prepareCardLayout(n,cardLayoutSettings),/missing font/);assert.equal(cardLayoutGuard(n),before);
  n=card();(globalThis as any).figma.loadFontAsync=async()=>{n.children[0].characters='changed';};await assert.rejects(()=>prepareCardLayout(n,cardLayoutSettings),/加载字体时/);assert.equal(n.layoutMode,'NONE');
  n=card();const prepared=await prepareCardLayout(n,cardLayoutSettings);await prepared.execute();n.children[0].textAutoResize='NONE';await assert.rejects(()=>prepared.verify(),/文字未开启/);await prepared.rollback();assert.equal(n.layoutMode,'NONE');
});
