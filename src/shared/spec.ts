import type { ColorToken } from './types';
export const SPEC_URL = 'https://www.figma.com/design/5ruGCIJoN5kV6RPzpK8w0P/基础规范2026（修订中）?node-id=0-1';
export const SPEC_TITLE = '基础规范2026（修订中）';
export const PLUGIN_VERSION = '2.6.1';
export const SPEC_VERSION = '基础规范2026 · 文字 V1.8、圆角 V5';
export const SPEC_PAGES = { text:'0-1', radius:'1-1132', grid:'1-14472', feedback:'1-14473' };
export function specPageUrl(page: keyof typeof SPEC_PAGES) {
  return SPEC_URL.replace(/node-id=[^&]+/, `node-id=${SPEC_PAGES[page]}`);
}
export const TYPOGRAPHY_SPEC = {
  family: 'PingFang SC',
  sizes: [
    { size: 22, lineHeight: 32 },
    { size: 26, lineHeight: 36 },
    { size: 30, lineHeight: 42 },
    { size: 40, lineHeight: 56 },
  ],
  weights: ['Regular', 'Medium'],
  price: { family: 'Akrobat', style: 'ExtraBold', sizes: [40, 56] },
  textColors: [
    { label: 'C1 主要文字', hex: '#0F1115' },
    { label: 'C2 次要文字', hex: '#65676B' },
    { label: 'C3 禁用文字', hex: '#8B8E94' },
  ],
};
export const LAYOUT_SPEC = {
  moduleStep: 8, detailStep: 4, touchSize: 48, touchGap: 8,
};
export const LAYOUT_GUIDELINES = [
  ['信息分组', '按内容亲疏组织容器，检查组内与组间距离的比例，结合下单页、售后申请等示例核对。'],
  ['容器间距示例', '源稿容器拆分示例标注 16、32 和上下 24，结合页面结构使用。'],
] as const;
export const FEEDBACK_GUIDELINES = [
  ['轻提示 Toast', '短暂反馈操作进度和结果。连续状态在原位更新，结果短暂展示后消失。文案优先一行，必要时两行，横排最小宽度 168px。'],
  ['公告栏 NoticeBar', '按信息、警示、风险选择等级。默认最多两行，关键信息完整可读。实际溢出时可展开，有独立页面时可查看详情。'],
  ['气泡 Popover', '用于说明或引导。尖角指向对应元素，正文说明所指功能、状态或操作。'],
  ['站内浮动通知 In-App Banner', '位于页面顶部或底部。消息通知保留可回看的入口，业务引导提供一个明确的主操作。'],
] as const;
export const MANUAL_REVIEW = [
  '文字角色、价格小数与单位、C3 禁用语义及品牌／状态／反白文字',
  '标准组件圆角优先，同级一致，核对嵌套、贴边、拼接与裁切',
  '栅格的信息分组、对齐和容器间距比例',
  '提示选型、等级、文案行数、指向关系与反馈时机',
];
export const RADIUS_SPEC = {
  image: { thresholds:[160,400], values:[8,12,16] },
  module: { thresholds:[160,320], values:[8,12,16] },
  tag: { thresholds:[40,80], values:[4,8,12] },
  dialog:24, toast:24, sheetTop:32, listCard:16,
};
export const PRIMITIVES: ColorToken[] = [
  ['品牌/红','#FF0F27'], ['背景浅红','#FFF2F2'], ['中性色/强','#111111'],
  ['中性色/次级','#666666'], ['中性色/三级','#999999'], ['中性色/弱','#BBBBBB'],
  ['中性色/白','#FFFFFF'], ['中性色/页面背景','#F8F8F8'], ['中性色/分割线','#F0F0F0'],
  ['中性色/描边','#D8D8D8'], ['中性色/蒙层-70','#111111',0.7],
  ['反馈/警示','#FFA628'], ['反馈/警示背景','#FFFAED'], ['反馈/成功','#72D954'],
  ['链接/默认','#42A0FF'], ['链接/背景','#ECF5FF']
].map(([name,hex,alpha]) => ({ name: String(name), hex: String(hex), alpha: Number(alpha ?? 1) }));
export const SEMANTICS: ColorToken[] = [
  ['品牌/主色','品牌/红'], ['品牌/背景','背景浅红'],
  ['文字/一级','中性色/强'], ['文字/二级','中性色/次级'], ['文字/三级','中性色/三级'],
  ['文字/占位','中性色/弱'], ['文字/禁用','中性色/弱'], ['文字/白色','中性色/白'],
  ['背景/灰色','中性色/页面背景'], ['背景/白色','中性色/白'],
  ['边框/默认','中性色/描边'], ['边框/分割线','中性色/分割线'], ['边框/弱操作','中性色/弱'],
  ['蒙层/遮罩','中性色/蒙层-70'], ['反馈/成功','反馈/成功'],
  ['反馈/警示','反馈/警示'], ['反馈/警示背景','反馈/警示背景'],
  ['链接/默认','链接/默认'], ['链接/背景','链接/背景']
].map(([name, primitive]) => ({ ...PRIMITIVES.find(t => t.name === primitive)!, name, primitive }));
export const BASE_SIZES = TYPOGRAPHY_SPEC.sizes.map(({ size }) => size);
export const RADII = [4,8,12,16,24,32];
export const RADIUS_NAMES = ['radius/xxs','radius/xs','radius/sm','radius/md','radius/lg','radius/xl'];
const teamName=/^(?:zhuan|zhuanzhuan|转转)[\s_-]*design$/i;
export function tokenName(name: string) { return name.replace(/^(?:zhuan|zhuanzhuan|转转)[\s_-]*design\s*\/\s*/i,'').replace(/^ZHUAN\s*\/\s*(?:Color Primitives|Color|Typography|Dimension)\s*\/\s*/i, '').trim().replace(/\s*\/\s*/g,'/').replace(/^品牌\/浅红$/, '背景浅红'); }
export function isSpecCollection(name: string) { return /^ZHUAN\s*\/\s*(Color Primitives|Color|Typography|Dimension)$/i.test(name.trim())||teamName.test(name.trim()); }
export function isTeamColorCollection(name:string,libraryName='') { return /^ZHUAN\s*\/\s*(?:Color Primitives|Color)$/i.test(name.trim())||teamName.test(name.trim())||teamName.test(libraryName.trim()); }
