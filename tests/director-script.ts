/** A volume for the harbour card, written for these tests: what a director hands in, whole and in pieces. */
export const TRUTH = '沈砚那晚是自己把灯熄掉的，他守着地窖里的老式发报机，等的是罗老板二十年前沉掉的那条船的消息';
export const CLOCK = '第三天涨潮之前，海关的小艇会来查封灯塔';
export const OUTLINE = `# 《退潮账》

### 板块 A：全景勘察与卷核定性
- 原件锚点：灯塔灭了三天；阿舟左手的旧伤；沈砚欠码头老板的一笔旧账。
- 主角定位：林越是外来的人，码头上只有阿舟肯同他说话。

### 板块 B：核心人物与独立关系网
- **阿舟** [既有]：搬运工，说话直，替沈砚瞒着一件事。
- **姜婶** [新增]：码头东头卖姜汤的，嗓门大，记账从不用纸，和阿舟的母亲是同乡。
- **验货书记** [新增]：跟着海关小艇来的年轻人，只露一面。

### 板块 C：后台实情与客观时钟
后台完整实情
${TRUTH}。姜婶每天多煮的那一碗汤，是托阿舟送下去的。
客观推进时钟
${CLOCK}；雾散之后，罗老板的船就要离港。

### 板块 D：分阶段动态推演
#### Phase 1：熄灯之后
- 时间与物理承接：雨夜，三号码头。阿舟把话说到一半又咽回去。
- 玩家分岔口：追问阿舟，或者自己去灯塔。

#### Phase 2：反锁的第三层
- 时间与物理承接：同一夜的后半夜，塔里有人住过的痕迹。
- 玩家分岔口：撬门、敲门，或者下楼去找罗老板。

#### Phase 3：退潮
- 时间与物理承接：第三天清早，海水退到灯塔脚下。
- 玩家分岔口：让发报机响完，或者亲手关掉它。

### 板块 E：收束形态与跨卷钩子库
- 收束条件：沈砚走出地窖，或者那条船的消息有了下落。
- 钩子：罗老板蒙着的左眼；一把没人认领的船钥匙。`;
export const INDEX = { title: '《退潮账》', phases: [{ n: 1, title: '熄灯之后' }, { n: 2, title: '反锁的第三层' }, { n: 3, title: '退潮' }], new_characters: [{ name: '姜婶', kind: 'npc', brief: '卖姜汤的，嗓门大，记账从不用纸', keywords: ['姜婶', '姜汤'] }, { name: '验货书记', kind: 'temp_event', brief: '跟着海关小艇来的年轻人', keywords: ['书记'] }] };
export const COLUMNS = ['【当前阶段与承接】', '【在场角色状态与情绪动因】', '【人物火花与本轮暗压】', '【情绪节奏与交互留白】', '【本轮忌口】'];
export const brief = (stage: string): string => `${COLUMNS[0]}${stage}。{{user}}还站在棚子底下，雨没有停。\n${COLUMNS[1]}阿舟右手攥着缆绳，对<user>多看了一眼，话到嘴边又换了个话头。\n${COLUMNS[2]}一句没说完的“那晚”，离说破只差半步。\n${COLUMNS[3]}先压着，把要不要追问留给{{user}}。\n${COLUMNS[4]}不要替阿舟把话说完。`;
export const ENTRIES = '#### 姜婶\n码头东头支着姜汤摊子，五十出头，嗓门能盖过汽笛。记账从不用纸，谁欠几碗张口就来。和阿舟的母亲是同乡，拿他当半个儿子管。\n\n#### 验货书记\n跟着海关小艇来的年轻人，制服太大，袖口总要卷两道。问话照着本子念，念错了会脸红。';
export const CHECK = '1. 去保守温吞：通过\n2. 命名嗅探：已修正：换成了码头上叫得出口的称呼\n3. 转场：通过';
export const delivery = (outline = OUTLINE, index: unknown = INDEX, first = brief('Phase 1 · 熄灯之后')): string => `<self_check>\n${CHECK}\n</self_check>\n<volume_outline>\n${outline}\n</volume_outline>\n<volume_index>\n${JSON.stringify(index)}\n</volume_index>\n<first_brief>\n${first}\n</first_brief>\n<new_entries>\n${ENTRIES}\n</new_entries>`;
/** What a keeper says about a scene. */
export const said = (more: Record<string, unknown> = {}): Record<string, unknown> => ({ drift_level: 0, reason: '顺着大纲在走', phase_cursor: 1, state_delta: '阿舟松了口', facts_add: [], local_patch: '', next_brief: brief('Phase 1 · 余温'), volume_completed: false, ...more });
