/** The built-in dress styles, shared by the compiler (which suggests one per card) and the panel (which paints them). */
export const LOOKS = {
  library: { name: '夜航书库', line: '墨蓝夜色、旧铜灯火，一整面墙的书', words: /图书馆|书店|古书|魔法师|魔术|巫师|秘密结社|学院|神秘学|卷轴|手札|\b(?:library|wizard|arcane|academy|occult)\b/gi },
  theatre: { name: '赤幕剧场', line: '红黑骨白、追光与幕布，每一幕都像开演', words: /怪盗|侦探|推理|悬疑|凶案|黑帮|犯罪|恐怖|诡异|怪谈|惊悚|马戏|剧院|舞台|复仇|吸血鬼|血族|审判|\b(?:noir|mafia|horror|thriller|vampire|theat(?:er|re)|crime)\b/gi },
  greenhouse: { name: '白昼温室', line: '象牙纸与植物绿，午后的光落在桌上', words: /校园|日常|恋爱|青春|田园|花店|咖啡|温馨|治愈|社团|同居|青梅|邻居|高中|大学|牧场|甜品|\b(?:slice of life|school|romance|cozy|cafe|farm)\b/gi },
  neon: { name: '霓雨回路', line: '雨夜霓虹、扫描线与切角屏幕', words: /赛博|霓虹|义体|机甲|人工智能|仿生|黑客|全息|星舰|空间站|末世|废土|丧尸|特工|超能力|\b(?:cyber\w*|neon|android|hacker|mecha|sci-?fi|spaceship|apocalypse)\b/gi },
  ink: { name: '墨岚', line: '宣纸水墨、远山与一枚朱印', words: /江湖|武侠|仙侠|修仙|修真|宗门|灵气|丹田|朝堂|王爷|古风|剑宗|内力|妖怪|宫廷|皇帝|将军|侠客|阴阳|道观|书院|\b(?:wuxia|xianxia|cultivation|jianghu)\b/gi },
  atlas: { name: '星图航志', line: '靛蓝天幕、金线星盘，世界摊开成一张图', words: /冒险|大陆|王国|帝国|勇者|魔王|地下城|迷宫|公会|骑士|巨龙|精灵|矮人|占星|神话|奇幻|炼金|航海|星域|女神|圣剑|\b(?:adventure|kingdom|dungeon|guild|knight|dragon|elf|fantasy|voyage)\b/gi },
} as const;
export type LookId = keyof typeof LOOKS;
export const LOOK_IDS = Object.keys(LOOKS) as LookId[];
export const isLook = (value: unknown): value is LookId => typeof value === 'string' && value in LOOKS;

/** One block of the card's own status panel. */
export interface HudBlock { title: string; /** Dotted paths; `*` stands for one level. Empty means the whole branch named by the title. */ paths: string[] }
/** How the built-in stage dresses up for one card. Colours left empty are taken from the cover when it is shown. */
export interface CardLook { base: LookId; accent: string; accent2: string; emblem: string; tagline: string; /** Lines for a card with no picture of its own. */ motif: string[]; hud: HudBlock[]; css: string; why: string }
/** Value ranges and choices, so gauges know where full is. */
export interface FieldHint { path: string; min?: number; max?: number; values?: (string | number | boolean)[]; note?: string }
