import test from 'node:test';
import assert from 'node:assert/strict';
import { lintNode } from '../src/plugin/rules';
import { readRadiusContext } from '../src/plugin/snapshot';
import { DEFAULT_SETTINGS, type NodeSnapshot, type PaintSnapshot, type RadiusRole, type ResolvedBinding } from '../src/shared/types';
import { makeCSV } from '../src/app/report';
const paint = (hex:string,alpha=1,binding?:ResolvedBinding):PaintSnapshot => ({ type:'SOLID',opacity:alpha,color:{ r:parseInt(hex.slice(1,3),16)/255,g:parseInt(hex.slice(3,5),16)/255,b:parseInt(hex.slice(5,7),16)/255 },binding });
const node = (data:Partial<NodeSnapshot>={}):NodeSnapshot => ({ id:'1:2',name:'测试',type:'RECTANGLE',path:'页面 / 测试',...data });
const binding = (name='品牌/主色',collection='ZHUAN / Color'):ResolvedBinding => ({ id:'v1',name,collection,verifiedCollection:true });
test('每层填充独立检查，部分绑定不能掩盖未绑定颜色',()=>{
  const issues=lintNode(node({ fills:[paint('#FF0F27',1,binding()),paint('#111111')] }),DEFAULT_SETTINGS);
  assert.equal(issues.length,1);assert.equal(issues[0].paintIndex,1);assert.equal(issues[0].rule,'missing-color-binding');
});
test('已应用样式或逐层变量的色板值通过',()=>{
  assert.equal(lintNode(node({ fills:[paint('#FFFFFF')],fillStyleId:'S:1' }),DEFAULT_SETTINGS).length,0);
  assert.equal(lintNode(node({ fills:[paint('#FF0F27',1,binding())] }),DEFAULT_SETTINGS).length,0);
});
test('图片、视频、不可见填充、透明填充不报缺颜色样式',()=>{
  assert.equal(lintNode(node({ fills:[{type:'IMAGE'},{type:'VIDEO'},{...paint('#111111'),visible:false},paint('#111111',0)] }),DEFAULT_SETTINGS).length,0);
});
test('未关联的渐变需要颜色样式',()=>{
  assert.equal(lintNode(node({ fills:[{type:'GRADIENT_LINEAR'}] }),DEFAULT_SETTINGS)[0].rule,'missing-color-binding');
});
test('混合文字逐区间检查，已应用样式区间不误报',()=>{
  const issues=lintNode(node({ type:'TEXT',runs:[
    { start:0,end:2,text:'标题',styleId:'S:1',font:{family:'PingFang SC',style:'Medium'},size:30,fills:[paint('#0F1115')],fillStyleId:'S:color' },
    { start:2,end:4,text:'正文',styleId:'',font:{family:'PingFang SC',style:'Regular'},size:26,fills:[paint('#65676B')],fillStyleId:'S:color' }
  ] }),DEFAULT_SETTINGS);
  assert.equal(issues.length,1);assert.equal(issues[0].rule,'missing-text-style');assert.equal(issues[0].start,2);
});
test('中性文字按源稿 C1、C2、C3 核对，品牌色和反白保留团队关联规则',()=>{
  const n=node({type:'TEXT',runs:[{
    start:0,end:2,text:'正文',styleId:'S:1',font:{family:'PingFang SC',style:'Regular'},size:26,fillStyleId:'S:color',
    fills:[paint('#0F1115'),paint('#65676B'),paint('#8B8E94'),paint('#FFFFFF'),paint('#FF0F27'),paint('#111111',1,{...binding('文字/一级'),teamColor:true})],
  }]});
  const [issue]=lintNode(n,DEFAULT_SETTINGS);
  assert.equal(lintNode(n,DEFAULT_SETTINGS).length,1);
  assert.equal(issue.rule,'text-neutral-color-outside-spec');
  assert.equal(issue.paintIndex,5);
  assert.match(issue.expected,/C3 用于禁用状态/);
});
test('正文允许两种字重，价格使用专用字号与 100% 行高',()=>{
  const body={start:0,end:2,text:'正文',styleId:'S:1',font:{family:'PingFang SC',style:'Light'},size:22,fills:[],fillStyleId:'',lineHeight:{unit:'PIXELS',value:32}} as const;
  const price={start:2,end:5,text:'100',styleId:'S:2',font:{family:'Akrobat',style:'Bold'},size:40,fills:[],fillStyleId:'',lineHeight:{unit:'PERCENT',value:100}} as const;
  const n=node({type:'TEXT',runs:[{...body,fills:[]},{...price,fills:[]}]});
  assert.deepEqual(lintNode(n,DEFAULT_SETTINGS).map(i=>i.rule),['font-weight-outside-spec','price-font-style']);
  n.runs![0].font={family:'PingFang SC',style:'Medium'};
  n.runs![1].font={family:'Akrobat',style:'Extra Bold'};
  assert.equal(lintNode(n,DEFAULT_SETTINGS).length,0);
  n.runs![1].lineHeight={unit:'PIXELS',value:40};
  assert.deepEqual(lintNode(n,DEFAULT_SETTINGS).map(i=>i.rule),['line-height-outside-spec']);
  n.runs![1].size=30;
  const issues=lintNode(n,DEFAULT_SETTINGS);
  assert.deepEqual(issues.map(i=>i.rule),['font-size-outside-spec','line-height-outside-spec']);
  assert.match(issues[0].expected,/40、56/);
});
test('半值标尺仅由用户显式设置决定',()=>{
  const n=node({type:'TEXT',runs:[{start:0,end:2,text:'中文',styleId:'S:1',font:{family:'PingFang SC',style:'Regular'},size:13,fills:[],fillStyleId:'',lineHeight:{unit:'PIXELS',value:18}}]});
  assert.equal(lintNode(n,DEFAULT_SETTINGS)[0].rule,'font-size-outside-spec');
  assert.equal(lintNode(n,{...DEFAULT_SETTINGS,scale:0.5}).length,0);
});
test('四个角分别检查，一个角绑定变量不能跳过其他角',()=>{
  const issues=lintNode(node({ corners:[{field:'topLeftRadius',label:'左上圆角',value:8,binding:binding('radius/xs','ZHUAN / Dimension')},{field:'topRightRadius',label:'右上圆角',value:10},{field:'bottomLeftRadius',label:'左下圆角',value:0},{field:'bottomRightRadius',label:'右下圆角',value:32}] }),DEFAULT_SETTINGS);
  assert.equal(issues.length,1);assert.equal(issues[0].field,'topRightRadius');assert.equal(issues[0].actual,'10');
});
test('圆角绑定了已知变量但值与该 Token 不同，仍列为待核对',()=>{
  const issues=lintNode(node({corners:[{field:'topLeftRadius',label:'左上圆角',value:16,binding:binding('radius/xs','ZHUAN / Dimension')}]}),DEFAULT_SETTINGS);
  assert.equal(issues[0].rule,'radius-token-value-mismatch');
});
test('圆角按用途检查短边或高度及临界值，按标尺等比换算',()=>{
  const cases: [RadiusRole,number,number,number][] = [
    ['image',500,160,8],['image',500,161,12],['image',500,400,12],['image',500,401,16],
    ['module',160,500,8],['module',161,500,12],['module',320,500,12],['module',321,500,16],
    ['tag',18,40,4],['tag',18,41,8],['tag',18,80,8],['tag',18,81,12],
    ['button',300,41,20.5],['dialog',300,200,24],['toast',300,80,24],['listCard',300,80,16],
  ];
  for (const [role,width,height,value] of cases) {
    for (const scale of [1,0.5] as const) {
      const n=node({radiusContext:{role,width:width*scale,height:height*scale},corners:[{field:'topLeftRadius',label:'左上圆角',value:0}]});
      const settings={...DEFAULT_SETTINGS,scale};
      const issues=lintNode(n,settings);
      assert.equal(issues.length,1,`${role} ${width}×${height} @ ${scale}`);
      assert.ok(issues[0].suggestions[0].endsWith(` ${value * scale} Figma 单位`));
      n.corners![0].value=value*scale;
      assert.equal(lintNode(n,settings).length,0);
    }
  }
});
test('底部弹层上圆角下直角，未分类完整全圆角按几何确认',()=>{
  const fields=['topLeftRadius','topRightRadius','bottomRightRadius','bottomLeftRadius'];
  const n=node({radiusContext:{role:'sheet',width:300,height:200},corners:fields.map(field=>({field,label:field,value:24}))});
  assert.deepEqual(lintNode(n,DEFAULT_SETTINGS).map(i=>i.expected.split(' · ')[1]),['32 Figma 单位','32 Figma 单位','0 Figma 单位','0 Figma 单位']);
  n.corners!.forEach((corner,index)=>{corner.value=index<2?32:0;});
  assert.equal(lintNode(n,DEFAULT_SETTINGS).length,0);
  n.radiusContext={width:300,height:120};
  n.corners!.forEach(corner=>{corner.value=60;});
  assert.equal(lintNode(n,DEFAULT_SETTINGS).length,0);
  n.corners![0].value=999;
  assert.ok(lintNode(n,DEFAULT_SETTINGS).every(i=>i.suggestions.length===0));
});
test('识别限定图层名和独立图片，并保留组件、嵌套和贴角边界',()=>{
  const box=(name:string,overrides:object={})=>({name,type:'RECTANGLE',x:20,y:20,width:200,height:180,parent:null,fills:[],...overrides}) as unknown as SceneNode;
  assert.equal(readRadiusContext(box('按钮 / 主操作')).role,'button');
  assert.equal(readRadiusContext(box('按钮组')).role,undefined);
  assert.equal(readRadiusContext(box('底部抽屉-商品')).role,'sheet');
  assert.equal(readRadiusContext(box('矩形',{fills:[{type:'IMAGE',visible:true,opacity:1}]})).role,'image');
  assert.equal(readRadiusContext(box('矩形',{fills:[{type:'IMAGE',visible:false}]})).role,undefined);
  const component=box('组件',{type:'COMPONENT'});
  const inside=box('标签',{parent:component});
  assert.equal(readRadiusContext(inside).protection,'component');
  const corners=[{field:'topLeftRadius',label:'左上圆角',value:10}];
  assert.equal(lintNode(node({corners,radiusContext:readRadiusContext(inside)}),DEFAULT_SETTINGS).length,0);
  const roundParent=box('模块',{type:'FRAME',width:300,height:300,topLeftRadius:12});
  const image=box('图片',{parent:roundParent});
  assert.equal(readRadiusContext(image).protection,'boundary');
  const mask=box('遮罩',{isMask:true,visible:true});
  const maskedImage=box('图片',{parent:box('组',{type:'GROUP',children:[mask]})});
  assert.equal(readRadiusContext(maskedImage).protection,'boundary');
  const boundary=box('按钮',{parent:box('画板',{type:'FRAME',width:300,height:300}),x:0,y:0});
  const issues=lintNode(node({corners,radiusContext:readRadiusContext(boundary)}),DEFAULT_SETTINGS);
  assert.deepEqual(issues.map(i=>i.rule),['radius-boundary-review']);
  assert.equal(issues[0].suggestions.length,0);
});
test('同 HEX 的蒙层必须保留 70% 不透明度',()=>{
  const issues=lintNode(node({fills:[paint('#111111',1,binding('蒙层/遮罩'))]}),DEFAULT_SETTINGS);
  assert.ok(issues.some(i=>i.rule==='token-value-mismatch'));
  assert.equal(lintNode(node({fills:[paint('#111111',0.7,binding('蒙层/遮罩'))]}),DEFAULT_SETTINGS).length,0);
});
test('语义建议需要已知集合证据，不将其他库同名变量当成 ZHUAN',()=>{
  const n=node({type:'TEXT',runs:[{start:0,end:2,text:'文字',styleId:'S:1',font:{family:'PingFang SC',style:'Regular'},size:22,fills:[paint('#FFFFFF',1,binding('背景/白色'))],fillStyleId:''}]});
  assert.equal(lintNode(n,{...DEFAULT_SETTINGS,semanticHints:true})[0].rule,'semantic-color-context');
  n.runs![0].fills[0].binding!.verifiedCollection=false;
  assert.equal(lintNode(n,{...DEFAULT_SETTINGS,semanticHints:true}).length,0);
});
test('忽略指纹包含实际值，修改属性后问题会重新出现',()=>{
  const one=lintNode(node({fills:[paint('#111111')]}),DEFAULT_SETTINGS)[0];
  const two=lintNode(node({fills:[paint('#666666')]}),DEFAULT_SETTINGS)[0];
  assert.equal(one.id,two.id);assert.notEqual(one.fingerprint,two.fingerprint);
});
test('无法读取的绑定是待核对问题',()=>{
  const issues=lintNode(node({fills:[paint('#FF0F27',1,{...binding(),unavailable:true})]}),DEFAULT_SETTINGS);
  assert.equal(issues[0].rule,'unresolved-color-variable');assert.equal(issues[0].severity,'warning');
});
test('CSV 防止图层名触发电子表格公式，保留 BOM 和元数据',()=>{
  const issues=lintNode(node({name:'=HYPERLINK("bad")',fills:[paint('#111111')]}),DEFAULT_SETTINGS);
  const csv=makeCSV({issues,ignored:[],scanned:1,skipped:0,unreadable:0,complete:true,scope:'page',scopeNames:['Page'],pageName:'Page',pageId:'0:1',at:'2026-10-13',duration:100,settings:DEFAULT_SETTINGS,notices:[]});
  assert.ok(csv.startsWith('\ufeff'));assert.ok(csv.includes("'=HYPERLINK"));assert.ok(csv.includes('检查元数据'));
});
