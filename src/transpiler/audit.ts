/**
 * Reality check for a compiled pack: scans carried-over ST shells, checks first-turn writer prompts
 * for dual-track protocol conflicts, and summarizes preserved art assets & native views.
 */
import { existsSync, readFileSync } from 'node:fs';
import { baseTree, renderResolved, templateBase } from '../core/compose';
import { activateLore, plainWording } from '../core/lore';
import { loadPackDir, type LoadedPack } from '../core/packs';
import { checkPack, insidePack, RESIDUE_IN_PACK, type GateReport } from '../shared/gate';
import { applyRules, PLACEMENT, selectRules } from '../shared/rewrite';
import { safeMatcher } from '../core/safe-match';

export type AuditSeverity = 'error' | 'warning' | 'info';

export interface ShellFinding {
  severity: AuditSeverity;
  code: 'absent-host-api' | 'legacy-st-endpoint' | 'opaque-bundle' | 'host-banner-residue' | 'ephemeral-storage-write';
  where: string;
  title: string;
  message: string;
  snippet: string;
}

export interface DualTrackConflict {
  openingId: string;
  sourceKind: 'section' | 'lore';
  id: string;
  title: string;
  match: string;
  snippet: string;
}

export interface OpeningAudit {
  id: string;
  title: string;
  panel: boolean;
  sectionsCount: number;
  sectionsChars: number;
  activeLoreCount: number;
  activeLoreChars: number;
  totalChars: number;
  largestEntries: { kind: 'section' | 'lore'; id: string; title: string; chars: number }[];
  errors: string[];
}

export interface NativeViewAudit {
  id: string;
  title: string;
  mechanismId?: string;
  bytes: number;
  actions: string[];
  needs: string[];
  paths: string[];
  issues: string[];
}

export interface PackAuditReport {
  ok: boolean;
  pack: { id: string; version: string; reviewVersion?: string; title: string; system: string; framework: boolean };
  gate: Pick<GateReport, 'ok' | 'checked' | 'problems'> & { pending: number };
  shells: {
    errors: number;
    warnings: number;
    infos: number;
    findings: ShellFinding[];
  };
  firstTurn: {
    openings: OpeningAudit[];
    dualTrackConflicts: DualTrackConflict[];
    capabilities: {
      mechanisms: number;
      actions: number;
      rules: number;
      tasks: number;
      nativeViews: number;
      indexEntries: number;
    };
  };
  art: {
    avatar: string | null;
    assetsCount: number;
    assetsByKind: Record<string, number>;
    mediaCount: number;
    mediaByKind: Record<string, number>;
    bundles: { key: string; bytes: number }[];
  };
  views: {
    legacyCount: number;
    nativeCount: number;
    native: NativeViewAudit[];
    warnings: string[];
  };
}

/** Host management APIs that do not exist in Paradise Tavern (aligned with src/page/helper.ts ABSENT + loadPreset). */
const ABSENT_API_RE = /\b(createCharacter|createOrReplaceCharacter|deleteCharacter|installExtension|uninstallExtension|reinstallExtension|updateExtension|importRawCharacter|importRawPreset|importRawChat|createPreset|createOrReplacePreset|deletePreset|renamePreset|replacePreset|updatePresetWith|setPreset|loadPreset|createPersona|deletePersona|updateTavernHelper|updateFrontendVersion|rotateChatMessages)\s*\(/g;

/** Direct calls to legacy SillyTavern HTTP endpoints that always 404 inside Paradise Tavern. */
const LEGACY_ENDPOINT_RE = /['"`](\/(?:api\/(?:chats|characters|settings|worldinfo|presets|plugins|backends|extensions|avatars)|scripts\/extensions)[^'"`\s]*)['"`]/gi;

/** Large embedded compressed payloads (e.g. Zstd `KLUv`, runtime Zstd bundle loaders, or >16KB base64 blobs outside data:image/audio/font). */
const OPAQUE_ZSTD_RE = /KLUv\/[A-Za-z0-9+/=]{120,}|\b(?:readZstd|fzstd|zstdDecompress|fragmentsZst|decompressZstd)\b/i;
const OPAQUE_B64_RE = /(?<!data:(?:image|audio|video|font)\/[\w.+-]+;base64,)[A-Za-z0-9+/=]{16384,}/;

/** Leftover SillyTavern extension install prompts still visible in enabled UI code. */
const HOST_BANNER_RE = /(?:请(?:先)?(?:安装|启用|更新)[^。\n]{0,20}(?:酒馆助手|JS-?Slash-?Runner|Tavern\s?Helper|小白X|SillyTavern|提示词模板)|(?:未|没)(?:检测到|安装)[^。\n]{0,20}(?:酒馆助手|JS-?Slash-?Runner|Tavern\s?Helper|小白X)|刷新酒馆(?:页面|网页)?)/i;

/** Dual-track protocol guidance in prompt text or titles that contradicts native rp_check / state channels. */
const DUAL_TRACK_RE = /<\/?(?:UpdateVariable|VariableUpdate|JSONPatch|json_?patch)>|<StatusPlaceHolderImpl|\{\{(?:format|get)_(?:message|chat)_variable::|\{\{xbgetvar|(?<![\w.])_\.(?:set|insert|assign|remove)\(\s*['"]|(?:必须在回复(?:末尾|最后|结尾)|每次回复(?:都|必须)附带)[^。\n]{0,36}(?:UpdateVariable|JSONPatch|变量更新块|状态更新块|stat_data)|\bJSONPatch\b/i;
const DUAL_TRACK_TITLE_RE = /\[mvu_update\]|\b(?:UpdateVariable|VariableUpdate|JSONPatch|mvu_update)\b/i;

const clip = (text: string, index: number, radius = 90) =>
  text.slice(Math.max(0, index - radius), Math.min(text.length, index + radius)).replace(/\s+/g, ' ').trim();

export function scanPackShells(
  sources: { where: string; title: string; code: string; framework?: boolean }[],
): ShellFinding[] {
  const findings: ShellFinding[] = [];
  const seen = new Set<string>();
  const push = (finding: ShellFinding) => {
    const key = `${finding.code}|${finding.where}|${finding.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  for (const item of sources) {
    const { where, title, code } = item;
    if (!code) continue;
    for (const match of code.matchAll(ABSENT_API_RE)) {
      const api = match[1]!;
      push({
        severity: 'warning',
        code: 'absent-host-api',
        where,
        title,
        message: `调用了乐园书库不存在的旧酒馆管理接口 ${api}()`,
        snippet: clip(code, match.index ?? 0),
      });
    }
    for (const match of code.matchAll(LEGACY_ENDPOINT_RE)) {
      push({
        severity: 'error',
        code: 'legacy-st-endpoint',
        where,
        title,
        message: `直接请求旧酒馆私有后端路径 ${match[1]}（在乐园书库中恒为 404）`,
        snippet: clip(code, match.index ?? 0),
      });
    }
    const zstd = OPAQUE_ZSTD_RE.exec(code);
    if (zstd) {
      push({
        severity: 'warning',
        code: 'opaque-bundle',
        where,
        title,
        message: '含未拆包的 Zstd 压缩内嵌载荷，编译期未扫描其内部脚本，请解压审读或以原生视图替代',
        snippet: clip(code, zstd.index, 60),
      });
    } else {
      const blob = OPAQUE_B64_RE.exec(code);
      if (blob) {
        push({
          severity: 'warning',
          code: 'opaque-bundle',
          where,
          title,
          message: `含超大内嵌 Base64 载荷（≥16KB），请确认不含带病旧 ST 壳子`,
          snippet: clip(code, blob.index, 60),
        });
      }
    }
    const banner = HOST_BANNER_RE.exec(code);
    if (banner) {
      push({
        severity: 'warning',
        code: 'host-banner-residue',
        where,
        title,
        message: `残留旧宿主扩展安装或刷新提示：「${banner[0]}」`,
        snippet: clip(code, banner.index),
      });
    }
    if (item.framework) {
      const ls = /localStorage\.setItem\s*\(/.exec(code);
      if (ls) {
        push({
          severity: 'info',
          code: 'ephemeral-storage-write',
          where,
          title,
          message: '前端直接写 localStorage（在 MVU 卡中请确认是否为必要的持久化状态，避免把高频缓存当故事状态同步）',
          snippet: clip(code, ls.index),
        });
      }
    }
  }
  return findings;
}

export async function auditLoadedPack(
  pack: LoadedPack,
  options: { maxOpenings?: number; readFile?: (rel: string) => string | null } = {},
): Promise<Omit<PackAuditReport, 'ok' | 'gate'>> {
  const readText = options.readFile ?? ((rel: string) => {
    const file = insidePack(pack.dir, rel);
    return file && existsSync(file) ? readFileSync(file, 'utf8') : null;
  });

  // 1. Scan enabled regexes, UI scripts, and native views for broken ST shells
  const shellSources: { where: string; title: string; code: string; framework?: boolean }[] = [];
  const framework = pack.manifest.state.framework;
  for (const regex of pack.regexes) {
    if (!regex.enabled) continue;
    const code = regex.replace || (regex.file ? readText(regex.file) ?? '' : '');
    if (code) shellSources.push({ where: `regex:${regex.id}`, title: regex.title, code, framework });
  }
  for (const script of pack.ui.scripts) {
    if (!script.enabled) continue;
    const code = readText(script.file) ?? '';
    if (code) shellSources.push({ where: `script:${script.id}`, title: script.title, code, framework });
  }
  for (const view of pack.views ?? []) {
    const code = view.html ?? (view.file ? readText(view.file) ?? '' : '');
    if (code) shellSources.push({ where: `view:${view.id}`, title: view.title, code, framework });
  }
  const findings = scanPackShells(shellSources);

  // 2. First-turn prompt assembly & dual-track protocol conflict scan
  const hasNativeRules = pack.actions.length > 0 || (pack.mechanisms?.length ?? 0) > 0;
  const limit = options.maxOpenings ?? 5;
  const openings: OpeningAudit[] = [];
  const dualTrackConflicts: DualTrackConflict[] = [];
  const seenDual = new Set<string>();
  const cast = { user: '玩家', char: pack.manifest.cast.char || pack.manifest.title || '叙述者', persona: '' };
  const promptLoreRules = (depthOf: number) => selectRules(pack.regexes, { layer: 'prompt', placement: PLACEMENT.lore, depth: depthOf });

  for (const opening of pack.openings.slice(0, limit)) {
    const tree = baseTree(pack, cast);
    const errors: string[] = [];
    const base = templateBase(pack, { id: 'audit' }, cast, opening.prose ? [{ role: 'assistant', name: cast.char, text: opening.prose }] : [], {
      globals: structuredClone(pack.state.globals),
      stores: structuredClone(opening.stores ?? pack.state.stores),
      symbols: {},
      lore: pack.lore,
      seed: `audit:${opening.id}`,
      now: 0,
      turn: 1,
    });
    const rendered = await renderResolved({ ...base, tree }, pack.functions, (host) => {
      const found = activateLore({
        lore: pack.lore,
        host,
        messages: opening.prose ? [opening.prose] : [],
        scan: [],
        scanDepth: 3,
        depth: 1,
        history: [],
        seed: `audit:${opening.id}`,
        user: cast.user,
        char: cast.char,
      });
      errors.push(...found.errors);
      const sections = pack.sections.flatMap((record) => {
        const preset = (record as { preset?: { on?: boolean } }).preset;
        if (preset?.on === false) return [];
        try {
          const text = plainWording(host.text(record).trim(), pack.layout);
          return text ? [{ id: record.id, title: record.title, text }] : [];
        } catch (error) {
          errors.push(`${record.title}：${(error as Error).message}`);
          return [];
        }
      });
      const active = found.active
        .map((item) => ({
          id: item.record.id,
          title: item.record.title,
          text: plainWording(applyRules(item.text, promptLoreRules(item.record.depth), cast, safeMatcher).trim(), pack.layout),
        }))
        .filter((item) => item.text);
      return { sections, active };
    });

    const sectionsChars = rendered.sections.reduce((sum, s) => sum + s.text.length, 0);
    const activeLoreChars = rendered.active.reduce((sum, l) => sum + l.text.length, 0);
    const allItems = [
      ...rendered.sections.map((s) => ({ kind: 'section' as const, id: s.id, title: s.title, chars: s.text.length, text: s.text })),
      ...rendered.active.map((l) => ({ kind: 'lore' as const, id: l.id, title: l.title, chars: l.text.length, text: l.text })),
    ];
    const largestEntries = [...allItems]
      .sort((a, b) => b.chars - a.chars)
      .slice(0, 8)
      .map(({ kind, id, title, chars }) => ({ kind, id, title, chars }));

    for (const item of allItems) {
      const titleMatch = hasNativeRules ? DUAL_TRACK_TITLE_RE.exec(item.title) : null;
      const textMatch = (hasNativeRules ? DUAL_TRACK_RE : RESIDUE_IN_PACK).exec(item.text);
      const match = titleMatch ?? textMatch;
      if (!match) continue;
      const key = `${opening.id}|${item.kind}|${item.id}|${match[0]}`;
      if (seenDual.has(key)) continue;
      seenDual.add(key);
      dualTrackConflicts.push({
        openingId: opening.id,
        sourceKind: item.kind,
        id: item.id,
        title: item.title,
        match: match[0],
        snippet: titleMatch ? `标题含旧更新协议标记：${item.title}` : clip(item.text, textMatch!.index),
      });
    }

    openings.push({
      id: opening.id,
      title: opening.title,
      panel: opening.panel,
      sectionsCount: rendered.sections.length,
      sectionsChars,
      activeLoreCount: rendered.active.length,
      activeLoreChars,
      totalChars: sectionsChars + activeLoreChars,
      largestEntries,
      errors,
    });
  }

  // 3. Art assets & native views audit
  const assetsByKind: Record<string, number> = {};
  for (const asset of pack.ui.assets) assetsByKind[asset.kind] = (assetsByKind[asset.kind] ?? 0) + 1;
  const mediaByKind: Record<string, number> = {};
  for (const media of pack.ui.media) mediaByKind[media.kind] = (mediaByKind[media.kind] ?? 0) + 1;

  const actionIds = new Set(pack.actions.map((a) => a.id));
  const bundleKeys = new Set(pack.ui.bundles.map((b) => b.key));
  const viewWarnings: string[] = [];
  const nativeViews: NativeViewAudit[] = (pack.views ?? []).map((view) => {
    const html = view.html ?? (view.file ? readText(view.file) ?? '' : '');
    const issues: string[] = [];
    if (!html.trim()) issues.push('视图 HTML 为空');
    else if (html.length < 600 && !/<style\b/i.test(html)) issues.push('视图结构过于简陋（缺少样式且不足 600 字节），疑似测试表单');
    for (const act of view.actions ?? []) if (!actionIds.has(act)) issues.push(`绑定了不存在的动作 ${act}`);
    for (const key of view.needs ?? []) if (!bundleKeys.has(key)) issues.push(`引用了不存在的数据包 ${key}`);
    for (const msg of issues) viewWarnings.push(`视图「${view.title}」(${view.id})：${msg}`);
    return {
      id: view.id,
      title: view.title,
      mechanismId: view.mechanismId,
      bytes: Buffer.byteLength(html),
      actions: view.actions ?? [],
      needs: view.needs ?? [],
      paths: view.paths ?? [],
      issues,
    };
  });

  const index = pack.manifest.capabilityIndex;
  return {
    pack: {
      id: pack.manifest.id,
      version: pack.manifest.version,
      reviewVersion: pack.manifest.reviewVersion,
      title: pack.manifest.title,
      system: pack.manifest.state.system,
      framework,
    },
    shells: {
      errors: findings.filter((f) => f.severity === 'error').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      infos: findings.filter((f) => f.severity === 'info').length,
      findings,
    },
    firstTurn: {
      openings,
      dualTrackConflicts,
      capabilities: {
        mechanisms: pack.mechanisms?.length ?? 0,
        actions: pack.actions.length,
        rules: pack.rules.length,
        tasks: pack.tasks.length,
        nativeViews: nativeViews.length,
        indexEntries: index?.entries?.length ?? 0,
      },
    },
    art: {
      avatar: pack.manifest.avatar,
      assetsCount: pack.ui.assets.length,
      assetsByKind,
      mediaCount: pack.ui.media.length,
      mediaByKind,
      bundles: pack.ui.bundles.map(({ key, bytes }) => ({ key, bytes })),
    },
    views: {
      legacyCount: pack.ui.views.length,
      nativeCount: nativeViews.length,
      native: nativeViews,
      warnings: viewWarnings,
    },
  };
}

export async function auditPack(packDir: string, options: { maxOpenings?: number } = {}): Promise<PackAuditReport> {
  const gate = checkPack(packDir);
  if (!gate.id || !gate.version) {
    return {
      ok: false,
      pack: { id: gate.id ?? '', version: gate.version ?? '', title: gate.title ?? '', system: 'none', framework: false },
      gate: { ok: false, checked: gate.checked, problems: gate.problems, pending: gate.pending.length },
      shells: { errors: 0, warnings: 0, infos: 0, findings: [] },
      firstTurn: { openings: [], dualTrackConflicts: [], capabilities: { mechanisms: 0, actions: 0, rules: 0, tasks: 0, nativeViews: 0, indexEntries: 0 } },
      art: { avatar: null, assetsCount: 0, assetsByKind: {}, mediaCount: 0, mediaByKind: {}, bundles: [] },
      views: { legacyCount: 0, nativeCount: 0, native: [], warnings: [] },
    };
  }
  const loaded = loadPackDir(packDir);
  const body = await auditLoadedPack(loaded, options);
  const ok = gate.ok && body.shells.errors === 0 && body.firstTurn.dualTrackConflicts.length === 0
    && body.views.native.every((v) => !v.issues.some((i) => i.startsWith('视图 HTML 为空') || i.startsWith('绑定了不存在') || i.startsWith('引用了不存在')));
  return {
    ok,
    ...body,
    gate: { ok: gate.ok, checked: gate.checked, problems: gate.problems, pending: gate.pending.length },
  };
}
