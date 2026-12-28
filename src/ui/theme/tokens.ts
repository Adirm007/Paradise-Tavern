/** The public vocabulary of the look: every custom property and every stable hook, with the words the workshop shows. */
export type TokenKind = 'color' | 'size' | 'number' | 'font' | 'image' | 'text';
export interface TokenInfo { name: string; label: string; kind: TokenKind; group: string; hint?: string; range?: [number, number, number, string] }

const group = (name: string, rows: [string, string, TokenKind, string?, [number, number, number, string]?][]): TokenInfo[] => rows.map(([token, label, kind, hint, range]) => ({ name: `--pt-${token}`, label, kind, group: name, ...(hint ? { hint } : {}), ...(range ? { range } : {}) }));

export const TOKENS: TokenInfo[] = [
  ...group('底色', [
    ['bg', '最底层', 'color', '布景画不到的地方'], ['bg-2', '底层渐变另一端', 'color'], ['surface', '面板', 'color', '抽屉、对话框、卡片'], ['surface-2', '面板内的凹槽', 'color', '输入框、列表底'], ['raised', '浮起的小件', 'color', '标签、菜单、悬停'],
    ['ink', '正文字色', 'color'], ['ink-2', '次要文字', 'color'], ['ink-3', '注脚文字', 'color'],
  ]),
  ...group('点缀', [
    ['accent', '主色', 'color', '贯穿全场的那一种颜色'], ['accent-text', '主色写成的字', 'color', '小标题、选中的项。平时由主色和正文字色调出，主色一改它跟着改'], ['accent-ink', '主色上的字', 'color'], ['accent-2', '辅色', 'color'], ['line', '描边', 'color'], ['line-2', '细分隔线', 'color'], ['glow', '光晕', 'color', '灯火、焦点、当前项'],
    ['good', '增益', 'color'], ['warn', '提醒', 'color'], ['bad', '损耗与危险', 'color'],
  ]),
  ...group('文字角色', [
    ['narr', '旁白', 'color'], ['say', '对白', 'color'], ['think', '心声', 'color'], ['scene', '场景字', 'color'], ['user', '玩家的行动', 'color'],
  ]),
  ...group('字体', [
    ['font-display', '大标题字体', 'font', '书名、章节、幕间大字'], ['font-label', '小标题字体', 'font', '名牌、标签、抽屉标题这类小字，选清楚好认的'], ['label-weight', '小标题粗细', 'number', undefined, [300, 900, 100, '']], ['font-body', '正文字体', 'font'], ['font-ui', '界面字体', 'font'], ['font-num', '数字字体', 'font'],
    ['size', '正文字号', 'size', undefined, [13, 26, 0.5, 'px']], ['leading', '行距', 'number', undefined, [1.3, 2.6, 0.05, '']], ['measure', '正文最宽', 'size', undefined, [420, 1200, 10, 'px']], ['tracking', '正文字距', 'size', undefined, [0, 0.2, 0.01, 'em']],
  ]),
  ...group('形状', [
    ['radius', '大圆角', 'size', undefined, [0, 32, 1, 'px']], ['radius-s', '小圆角', 'size', undefined, [0, 24, 1, 'px']], ['btn-clip', '按钮轮廓', 'text', 'CSS clip-path'], ['plate-clip', '名牌轮廓', 'text', 'CSS clip-path'], ['card-clip', '卡片轮廓', 'text', 'CSS clip-path'],
    ['frame', '边框图样', 'image', '九宫格图，黑色部分会被描边颜色填满'], ['frame-width', '边框厚度', 'size', undefined, [0, 64, 1, 'px']], ['frame-paint', '边框颜料', 'text', '任意 CSS 背景，渐变也可以'], ['mark', '分隔花饰', 'image'],
  ]),
  ...group('材质', [
    ['texture', '面板纹理', 'image'], ['texture-mix', '纹理混合', 'text', 'mix-blend-mode'], ['texture-opacity', '纹理浓度', 'number', undefined, [0, 1, 0.02, '']], ['blur', '面板后的虚化', 'size', undefined, [0, 40, 1, 'px']], ['shadow', '面板投影', 'text'], ['inset', '面板内光', 'text'],
  ]),
  ...group('舞台', [
    ['box-bg', '对话框底', 'text', '剧场模式下方的大框'], ['box-ink', '对话框文字', 'color'], ['plate-bg', '名牌底', 'text'], ['plate-ink', '名牌字', 'color'], ['bubble', '角色气泡', 'text'], ['bubble-user', '玩家气泡', 'text'], ['choice-bg', '选项底', 'text'], ['portrait', '头像尺寸', 'size', undefined, [28, 120, 2, 'px']],
  ]),
  ...group('动效', [
    ['speed', '动效时长倍率', 'number', '0 为立即完成', [0, 2, 0.1, '']], ['ease', '缓动曲线', 'text'], ['type', '逐字间隔（毫秒）', 'number', undefined, [0, 90, 2, '']],
  ]),
  ...group('滚动条', [
    ['scroll', '滑块', 'color'], ['scroll-track', '滑轨', 'color'], ['scroll-width', '粗细', 'size', undefined, [4, 18, 1, 'px']],
  ]),
];

export const TOKEN_NAMES = TOKENS.map((item) => item.name);

/** Stable places to hang styles on. These names are kept across versions. */
export const HOOKS: { group: string; rows: [string, string][] }[] = [
  { group: '根', rows: [[':root[data-look="library"]', '当前底子：library / theatre / greenhouse / neon / ink / atlas'], [':root[data-tone="dark"]', '深色或浅色：dark / light'], [':root[data-wide="true"]', '宽屏或侧栏'], [':root[data-card="…"]', '当前卡的 id，可以只给某张卡写样式'], ['[data-scene="stage"]', '当前页面：library / pack / start / stage / workshop / house / mods / settings / intake / import']] },
  { group: '外壳', rows: [['.pt-scenery', '整张布景'], ['.pt-scenery canvas', '布景的每一层'], ['.pt-top', '顶栏'], ['.pt-rail', '宽屏左侧导航'], ['.pt-tabs', '窄屏底部导航'], ['.pt-views', '视图切换条'], ['.pt-drawer', '抽屉'], ['.pt-modal', '弹窗'], ['.pt-toast', '提示']] },
  { group: '舞台', rows: [['#chat / .pt-read', '正文滚动区'], ['.mes / .pt-turn', '一幕'], ['.mes_text / .pt-text', '一幕的正文'], ['.pt-narr', '旁白段落'], ['.pt-say', '一句对白，data-who 是说话人'], ['.pt-think', '心声'], ['.pt-gloss', '双语正文里原文那一行，小字附在译文旁边'], ['.pt-place', '场景标题'], ['.pt-effect', '带名字的特效块，data-kind 是名字'], ['.pt-act', '玩家的行动'], ['.name_text / .pt-plate', '名牌'], ['.avatar / .pt-portrait', '头像与立绘框'], ['.pt-box', '剧场对话框'], ['.pt-figure', '剧场立绘；卡自带的立绘会多一个 .is-cut'], ['.pt-crest', '没有立绘时的徽记'], ['.pt-setpiece', '卡自带的背景'], ['.pt-cg', '卡自带的 CG，铺满剧场'], ['.pt-setting', '书页里的背景横幅'], ['.pt-track', '书页里的配乐与语音'], ['.pt-turn-head', '一幕的题头'], ['.pt-brief', '面板代写的行动全文'], ['.pt-yourturn', '“轮到你了”'], ['.pt-choice', '选项'], ['.pt-changes', '状态变化'], ['.pt-gift', '附件']] },
  { group: '输入区', rows: [['#send_form / .pt-composer', '整个输入区'], ['#send_textarea', '输入框'], ['#send_but', '送出'], ['.pt-quick', '快捷按钮条']] },
  { group: '书库', rows: [['.pt-hero', '续读横幅'], ['.pt-shelf', '书架'], ['.pt-book', '一本书，data-card 是卡 id'], ['.pt-slot', '一份存档']] },
  { group: '通用', rows: [['.pt-panel', '带边框的面板'], ['.pt-btn', '按钮，data-kind：main / line / quiet / danger'], ['.pt-chip', '小标签'], ['.pt-gauge', '量条'], ['.pt-field', '输入框'], ['.pt-switch', '开关'], ['.pt-mod', '插件页里的一张卡片，data-mod 是插件编号'], ['.pt-rule', '花饰分隔线']] },
];
