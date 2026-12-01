import { BASE_SIZES, RADII, RADIUS_NAMES, RADIUS_SPEC, PRIMITIVES, SEMANTICS, LAYOUT_SPEC, TYPOGRAPHY_SPEC, tokenName } from '../shared/spec';
import type { Issue, NodeSnapshot, PaintSnapshot, RadiusRole, Settings, ColorToken, TextRun } from '../shared/types';

export function hex(color: { r: number; g: number; b: number }) {
  return '#' + [color.r,color.g,color.b].map(c => Math.round(c*255).toString(16).padStart(2,'0')).join('').toUpperCase();
}
export function matchesColor(paint: PaintSnapshot, token: ColorToken) {
  return !!paint.color && hex(paint.color) === token.hex && Math.abs((paint.opacity ?? 1) - token.alpha) < 0.005;
}
export function isNeutralBodyPaint(paint: PaintSnapshot, run?: TextRun) {
  if (run?.font.family !== TYPOGRAPHY_SPEC.family || paint.type !== 'SOLID' || !paint.color || Math.abs((paint.opacity ?? 1) - 1) >= 0.005) return false;
  const { r, g, b } = paint.color;
  const maximum = Math.max(r, g, b);
  return maximum < 0.94 && maximum - Math.min(r, g, b) <= 0.05 &&
    !/^(品牌|背景|蒙层|反馈|链接)\//.test(tokenName(paint.binding?.name ?? ''));
}
function multiple(value: number, step: number) {
  return Number.isFinite(value) && value >= 0 && Math.abs(value / step - Math.round(value / step)) * step < 0.01;
}
export function sameFontStyle(actual: string, expected: string) {
  return actual.replace(/\s+/g, '').toLowerCase() === expected.replace(/\s+/g, '').toLowerCase();
}
export function textSizes(run: TextRun, scale: Settings['scale']) {
  const sizes = run.font.family === TYPOGRAPHY_SPEC.price.family ? TYPOGRAPHY_SPEC.price.sizes : BASE_SIZES;
  return sizes.map(size => size * scale);
}
export function targetLineHeight(run: TextRun, scale: Settings['scale']): { unit: 'PIXELS' | 'PERCENT'; value: number } | undefined {
  if (run.font.family === TYPOGRAPHY_SPEC.price.family) return { unit:'PERCENT',value:100 };
  if (run.font.family === TYPOGRAPHY_SPEC.family) {
    const pair = TYPOGRAPHY_SPEC.sizes.find(({size}) => Math.abs(size * scale - run.size) < 0.01);
    if (pair) return { unit:'PIXELS',value:pair.lineHeight * scale };
  }
}
function matchesLineHeight(lineHeight: NonNullable<TextRun['lineHeight']>, target: NonNullable<ReturnType<typeof targetLineHeight>>) {
  return lineHeight.unit === target.unit && Math.abs(lineHeight.value - target.value) < 0.01;
}
const radiusRoleNames: Record<RadiusRole,string> = {image:'独立图片',module:'模块',tag:'标签或选项',button:'按钮',dialog:'居中弹窗',toast:'轻提示',sheet:'底部弹层或抽屉',listCard:'列表卡片'};
function radiusTier(size:number, {thresholds,values}:{thresholds:readonly number[];values:readonly number[]}, scale:Settings['scale']) {
  if (!(Number.isFinite(size) && size > 0)) return undefined;
  const index = thresholds.findIndex(limit => size <= limit * scale + 0.001);
  return values[index === -1 ? values.length - 1 : index] * scale;
}
export function contextualRadius(node:NodeSnapshot, field:string, scale:Settings['scale']):number|undefined {
  const context = node.radiusContext;
  if (!context?.role) return undefined;
  const {role,width,height} = context;
  switch (role) {
    case 'image': case 'module': return radiusTier(Math.min(width,height),RADIUS_SPEC[role],scale);
    case 'tag': return radiusTier(height,RADIUS_SPEC.tag,scale);
    case 'button': return Number.isFinite(height) && height > 0 ? height / 2 : undefined;
    case 'sheet': return field.startsWith('top') ? RADIUS_SPEC.sheetTop * scale : 0;
    case 'dialog': case 'toast': case 'listCard': return RADIUS_SPEC[role] * scale;
  }
}
function closeRadius(actual:number, expected:number) { return Math.abs(actual - expected) < 0.001; }
export function lintNode(node: NodeSnapshot, settings: Settings): Issue[] {
  const issues: Issue[] = [];
  const add = (data: Omit<Issue,'id'|'fingerprint'|'nodeId'|'nodeName'|'nodeType'|'path'>) => {
    const id = [node.id,data.rule,data.field,data.start ?? '',data.end ?? '',data.paintIndex ?? ''].join(':');
    const fingerprint = JSON.stringify([id,data.actual,data.expected]);
    issues.push({ ...data,id,fingerprint,nodeId:node.id,nodeName:node.name,nodeType:node.type,path:node.path });
  };
  const paints = (items: PaintSnapshot[] | undefined, styleId: string | undefined, field: string, run?: TextRun) => {
    const category = field === 'strokes' ? 'stroke' : 'fill';
    if (!settings[category]) return;
    const { start, end } = run ?? {};
    (items ?? []).forEach((p,index) => {
      if (p.visible === false || p.opacity === 0 || p.type === 'IMAGE' || p.type === 'VIDEO') return;
      const actual = p.type === 'SOLID' && p.color ? `${hex(p.color)} · ${Math.round((p.opacity ?? 1)*100)}%` : '渐变填充';
      const common = { category,field,paintIndex:index,start,end,actual,swatch:p.color ? hex(p.color) : undefined } as const;
      let suggestions = SEMANTICS.filter(t => matchesColor(p,t));
      if (start !== undefined) suggestions = suggestions.filter(t => !/^(背景|边框|蒙层)\//.test(t.name));
      else if (category === 'stroke') suggestions = suggestions.filter(t => !/^(文字|背景|蒙层)\//.test(t.name));
      const foundationNeutral = settings.checkSpec && isNeutralBodyPaint(p, run);
      const documented = foundationNeutral && TYPOGRAPHY_SPEC.textColors.find(t => t.hex === common.swatch);
      const tips = documented ? [`${documented.label} · ${documented.hex}`] : foundationNeutral ? [] : suggestions.map(t => `${t.name} · ${t.hex}${t.alpha < 1 ? ` / ${t.alpha*100}%` : ''}`);
      if (!styleId && !p.binding) add({ ...common,rule:'missing-color-binding',severity:'error',title:category === 'fill' ? '填充未关联颜色样式或变量' : '描边未关联颜色样式或变量',expected:'关联颜色样式，或为每个颜色绑定变量',suggestions:tips });
      if (p.binding?.unavailable) add({ ...common,rule:'unresolved-color-variable',severity:'warning',title:'颜色变量无法读取',expected:'检查变量是否存在，以及团队库权限',suggestions:[] });
      if (!settings.checkSpec || p.type !== 'SOLID') return;
      const liveTeamAssociation=p.teamStyle===true||p.binding?.teamColor===true&&!p.binding.unavailable;
      if (foundationNeutral) {
        if (!documented) add({ ...common,rule:'text-neutral-color-outside-spec',severity:'warning',title:'中性文字色需要核对',expected:'按文字用途选择 C1、C2 或 C3，C3 用于禁用状态',suggestions:TYPOGRAPHY_SPEC.textColors.map(t => `${t.label} · ${t.hex}`) });
      } else if (!liveTeamAssociation&&!p.teamMatch&&(p.teamPaletteAvailable||!PRIMITIVES.some(t => matchesColor(p,t)))) add({ ...common,rule:'color-outside-spec',severity:'warning',title:'颜色或不透明度不在规范色板中',expected:'核对团队颜色库当前值；未读取到团队库时参考团队色板快照',suggestions:tips });
      const b = p.binding;
      if (!b || b.unavailable) return;
      const name = tokenName(b.name);
      const known = /Color Primitives$/i.test(b.collection) ? PRIMITIVES.find(t => t.name === name) : SEMANTICS.find(t => t.name === name);
      if (!liveTeamAssociation&&b.verifiedCollection && /Color(?: Primitives)?$/i.test(b.collection) && !known) add({ ...common,rule:'unknown-color-token',severity:'warning',title:'变量不在当前规范快照中',actual:`${b.collection} / ${b.name}`,expected:'核对规范是否更新，或是否引用了其他业务变量',suggestions:[] });
      if (!foundationNeutral&&!liveTeamAssociation&&known && b.verifiedCollection && !matchesColor(p,known)) add({ ...common,rule:'token-value-mismatch',severity:'warning',title:'变量颜色与规范快照不一致',expected:`${known.name} · ${known.hex} / ${known.alpha*100}%`,suggestions:[] });
      if (!settings.semanticHints || !b.verifiedCollection) return;
      if (/Color Primitives$/i.test(b.collection)) add({ ...common,rule:'prefer-semantic-color',severity:'warning',title:'建议使用按用途命名的语义颜色',actual:`${b.collection} / ${b.name}`,expected:'优先绑定 ZHUAN / Color 语义变量',suggestions:tips });
      else if ((b.teamColor||/Color$/i.test(b.collection)) && ((start !== undefined && /^(背景|边框|蒙层)\//.test(name)) || (category === 'stroke' && /^(文字|背景|蒙层)\//.test(name)))) add({ ...common,rule:'semantic-color-context',severity:'warning',title:'颜色语义用途需要核对',actual:`${b.name} · ${actual}`,expected:start !== undefined ? '文字通常使用文字、品牌、反馈或链接语义色' : '描边通常使用边框语义色',suggestions:tips });
    });
  };
  if (node.runs) {
    for (const run of node.runs) {
      if (settings.text) {
        const common = { category:'text',field:'text',start:run.start,end:run.end } as const;
        const actual = `${run.font.family} ${run.font.style} · ${run.size}`;
        if (!run.styleId) add({ ...common,actual,rule:'missing-text-style',severity:'error',title:'文字未套用文字样式',expected:'为该文字区间应用文字样式',suggestions:[] });
        if (settings.checkSpec) {
          const chinese = /[\u3400-\u9fff]/.test(run.text);
          const { family,weights,price } = TYPOGRAPHY_SPEC;
          const isPrice = run.font.family === price.family;
          const isBody = run.font.family === family;
          if (chinese && !isBody) add({ ...common,actual:run.font.family,rule:'font-family-outside-spec',severity:'warning',title:'字体家族需要核对',expected:`中文正文：${family}`,suggestions:[] });
          if (isBody && !weights.some(weight => sameFontStyle(run.font.style,weight))) add({ ...common,actual:run.font.style,rule:'font-weight-outside-spec',severity:'warning',title:'正文字重需要核对',expected:`${family} ${weights.join(' 或 ')}`,suggestions:[] });
          if (isPrice && !sameFontStyle(run.font.style,price.style)) add({ ...common,actual:run.font.style,rule:'price-font-style',severity:'warning',title:'价格字形与规范不同',expected:`${price.family} ${price.style}`,suggestions:[] });
          const sizes = textSizes(run,settings.scale);
          if ((isBody||isPrice) && !sizes.some(size => Math.abs(size-run.size)<0.01)) add({ ...common,actual:String(run.size),rule:'font-size-outside-spec',severity:'warning',title:'字号不在规范范围中',expected:`${isPrice?'价格':'基础'}字号：${sizes.join('、')}`,suggestions:[] });
          const target = targetLineHeight(run,settings.scale);
          if (run.lineHeight && target && !matchesLineHeight(run.lineHeight,target)) {
            const lineHeight = run.lineHeight;
            const actualHeight = lineHeight.unit==='AUTO'?'自动行高':`${lineHeight.value}${lineHeight.unit==='PERCENT'?'%':' px'}`;
            const expectedHeight = `${target.value}${target.unit==='PERCENT'?'%':' px'}`;
            add({ ...common,field:'lineHeight',actual:isPrice?actualHeight:`${run.size} px 字号 · ${actualHeight}`,rule:'line-height-outside-spec',severity:'warning',title:isPrice?'价格行高不符合规范':'行高与字号搭配不符合规范',expected:isPrice?`价格行高 ${expectedHeight}`:`${run.size} px 字号对应 ${expectedHeight} 行高`,suggestions:[] });
          }
        }
      }
      paints(run.fills,run.fillStyleId,'fills',run);
    }
  } else paints(node.fills,node.fillStyleId,'fills');
  paints(node.strokes,node.strokeStyleId,'strokes');
  if (settings.radius && settings.checkSpec) {
    const allowed = RADII.map(value => value * settings.scale);
    const corners = node.corners ?? [];
    const context = node.radiusContext;
    const full = context ? Math.min(context.width,context.height)/2 : 0;
    const isFullRadius = full > 0 && corners.length === 4 && corners.every(corner => closeRadius(corner.value,full));
    for (const corner of corners) {
      const common = {category:'radius' as const,field:corner.field,severity:'warning' as const,suggestions:[] as string[]};
      if (corner.binding?.unavailable) {
        if (corner.value !== 0) add({ ...common,rule:'unresolved-radius-variable',title:`${corner.label}变量无法读取`,actual:corner.binding.name,expected:'检查变量及团队库权限' });
        continue;
      }
      if (context?.protection === 'component') continue;
      const target = contextualRadius(node,corner.field,settings.scale);
      const mismatch = target === undefined
        ? corner.value !== 0 && !allowed.some(value => closeRadius(corner.value,value)) && !isFullRadius
        : !closeRadius(corner.value,target);
      if (context?.protection === 'boundary') {
        if (mismatch) add({ ...common,rule:'radius-boundary-review',title:`${corner.label}需要核对组合边界`,actual:String(corner.value),expected:'按嵌套、裁切与贴边关系核对圆角' });
        continue;
      }
      if (mismatch) {
        const expected = target === undefined ? '确认图层用途后选择相应圆角' : `${radiusRoleNames[context!.role!]} · ${target} Figma 单位`;
        add({ ...common,rule:'radius-outside-spec',title:`${corner.label}不符合圆角规范`,actual:String(corner.value),expected,suggestions:target===undefined?[]:[expected] });
      }
      if (corner.value !== 0 && corner.binding?.verifiedCollection && /Dimension$/i.test(corner.binding.collection)) {
        const index=RADIUS_NAMES.indexOf(tokenName(corner.binding.name));
        if (index>=0 && !closeRadius(corner.value,allowed[index])) add({ ...common,rule:'radius-token-value-mismatch',title:`${corner.label}变量与规范快照不同`,actual:`${corner.binding.name} · ${corner.value}`,expected:`${RADIUS_NAMES[index]} · ${allowed[index]}` });
      }
    }
  }
  if (settings.layout && settings.checkSpec) {
    for (const spacing of node.layout?.spacing ?? []) {
      const step = spacing.step * settings.dpScale;
      if (!multiple(spacing.value,step)) add({category:'layout',field:spacing.field,rule:'layout-spacing-outside-spec',severity:'warning',title:`${spacing.label}需要核对布局基线`,actual:String(spacing.value),expected:`${spacing.label}优先采用 ${spacing.step}dp（${step} Figma 单位）的倍数；细小元素可用 4dp，按组件用途确认`,suggestions:[]});
    }
    const min = LAYOUT_SPEC.touchSize * settings.dpScale;
    if (node.touch && (node.touch.width < min - 0.01 || node.touch.height < min - 0.01)) add({category:'layout',field:'touchSize',rule:'touch-target-too-small',severity:'warning',title:'原型触控目标小于 48×48dp',actual:`${Number(node.touch.width.toFixed(2))} × ${Number(node.touch.height.toFixed(2))}`,expected:`触控区域至少 ${min} × ${min} Figma 单位（48×48dp）；核对实际点击区域与平台`,suggestions:[]});
    const gap = LAYOUT_SPEC.touchGap * settings.dpScale;
    if (node.layout?.touchGap !== undefined && node.layout.touchGap < gap - 0.01) add({category:'layout',field:'itemSpacing',rule:'touch-target-gap-too-small',severity:'warning',title:'相邻原型触控目标间距小于 8dp',actual:String(node.layout.touchGap),expected:`相邻目标间距至少 ${gap} Figma 单位（8dp）；核对实际触控区域`,suggestions:[]});
  }
  return issues;
}
