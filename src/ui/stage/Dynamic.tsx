/** Revision panels share the stage with the book and the card's page. Opening a panel never moves either. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { redact } from '../../sandbox/diagnostics';
import BRIDGE from 'inline:../../page/dynamic.ts';
import type { StoryView, ViewManifest } from '../../shared/api';
import { PACK_FILES, type UiFile } from '../../shared/pack';
import { parsePath, readPath } from '../../shared/logic';
import { BOOT } from '../bridge/link';
import { pagePolicy } from '../page/host';
import { ActionForm } from '../parts/Actions';
import { Button, Tap } from '../parts/basic';
import { Boundary } from '../shell/Boundary';
import { desk, effectiveOf, storyKitKey, useDesk } from '../store/desk';

function bindings(story: StoryView, view: ViewManifest) {
  const fields = Object.fromEntries((view.paths ?? []).map((path) => [path, readPath(story.state, parsePath(path))]));
  return { fields, data: view.data, actions: view.actions ?? [], revisionId: view.revisionId };
}

/** Keep the old document running through resource fetches and in-flight calls. Transfer the draft just before swapping. */
function Resource({ story, view }: { story: StoryView; view: ViewManifest }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const next = useRef('');
  const loaded = useRef('');
  const ticket = useRef('');
  const draft = useRef<unknown>(undefined);
  const pending = useRef(0);
  const saving = useRef(false);
  const current = useRef({ story, view });
  const resources = useRef<Record<string, unknown>>({});
  const delivered = useRef<Record<string, unknown> | null>(null);
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const effective = effectiveOf(story);
  const stamp = effective?.viewStamp ?? effective?.stamp;
  const card = story.card!;
  const needs = JSON.stringify(view.needs ?? []);
  function replace() {
    const frame = ref.current;
    if (!frame || !next.current || pending.current || saving.current || ticket.current) return;
    if (loaded.current === next.current) { next.current = ''; return; }
    if (channel.current) {
      saving.current = true;
      channel.current.postMessage({ kind: 'save' });
    } else {
      ticket.current = crypto.randomUUID();
      loaded.current = next.current;
      frame.srcdoc = next.current.replace('<script>', `<script data-ticket="${ticket.current}">`);
      next.current = '';
    }
  }
  function update() {
    const live = current.current;
    if (!channel.current) return;
    const extra = delivered.current === resources.current ? {} : { resources: resources.current };
    channel.current.postMessage({ kind: 'update', detail: { ...bindings(live.story, live.view), ...extra }, draft: draft.current });
    delivered.current = resources.current;
    draft.current = undefined;
  }
  // Refresh fields and actions in place while the previous document finishes any pending checks.
  useLayoutEffect(() => {
    current.current = { story, view };
    resources.current = {};
  }, [card.id, card.version, needs, stamp]);
  useLayoutEffect(() => { current.current = { story, view }; update(); }, [story, view]);
  useEffect(() => {
    let live = true;
    setProblem('');
    const load = async () => {
      const bundles: Record<string, unknown> = Object.create(null);
      const problems: string[] = [];
      if (view.needs?.length) {
        try {
          const manifest: UiFile = JSON.parse(new TextDecoder().decode(await desk.host.resource(card, PACK_FILES.ui, effective)));
          await Promise.all(view.needs.map(async (key) => {
            const bundle = manifest.bundles.find((item) => item.key === key);
            if (!bundle) { problems.push(`缺少数据资源 ${key}`); return; }
            try {
              const bytes = await desk.host.resource(card, bundle.file, effective);
              const data = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
              bundles[key] = await new Response(data).json();
            } catch (error) { problems.push(`${key} · ${(error as Error).message}`); }
          }));
        } catch (error) { problems.push((error as Error).message); }
      }
      const html = view.html ?? new TextDecoder().decode(await desk.host.resource(card, view.file!, effective));
      if (!live) return;
      resources.current = bundles;
      if (problems.length) setProblem(redact(problems.join(' · ')));
      const { policy } = pagePolicy(card.csp, BOOT.csp);
      next.current = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', '&quot;')}"><meta name="viewport" content="width=device-width,initial-scale=1"><script>${BRIDGE}<\/script>${html}`;
      update();
      replace();
    };
    void load().catch((error: Error) => { if (live) setProblem(redact(error.message)); });
    return () => { live = false; next.current = ''; };
  }, [card.id, card.version, view.file, view.html, needs, stamp, retry]);
  // Accept only the port created in this document. A subsequent navigation cannot inherit its bindings.
  const connect = (event: MessageEvent) => {
    if (!ref.current || event.source !== ref.current.contentWindow || !ticket.current || event.data !== ticket.current) return;
    const port1 = event.ports[0];
    if (!port1) return;
    ticket.current = '';
    delivered.current = null;
    channel.current?.close();
    channel.current = port1;
    saving.current = false;
    port1.onmessage = async ({ data }) => {
      if (port1 !== channel.current) return;
      if (data?.kind === 'draft' && saving.current) {
        saving.current = false;
        if (pending.current || !next.current) return;
        draft.current = data.draft;
        channel.current = null; port1.close(); replace();
      }
      if (data?.kind !== 'check' || typeof data.id !== 'number') return;
      const live = current.current;
      pending.current++;
      try {
        const active = desk.get().story;
        if (active?.id !== live.story.id || active.head !== live.story.head || active.staged?.token !== live.story.staged?.token ||
          effectiveOf(active)?.stamp !== effectiveOf(live.story)?.stamp) throw new Error('故事或版本已变动，请按当前视图重试');
        if (typeof data.opId !== 'string' || !data.opId.trim()) throw new Error('操作编号为空，无法核对回执');
        if (!live.view.actions?.includes(data.action) || !live.story.card?.actions.some((item) => item.id === data.action)) throw new Error('本视图当前没有这项动作');
        const result = await desk.check(live.story, { action: data.action, params: data.params, opId: data.opId });
        port1.postMessage({ kind: 'result', id: data.id, result });
      } catch (error) { port1.postMessage({ kind: 'result', id: data.id, error: redact((error as Error).message) }); }
      finally { pending.current--; replace(); }
    };
    update();
    replace();
  };
  useLayoutEffect(() => {
    window.addEventListener('message', connect);
    return () => { window.removeEventListener('message', connect); channel.current?.close(); channel.current = null; ticket.current = ''; };
  }, []);
  return <>{problem && <p className="pt-notice" role="alert">{problem}<Button small onClick={() => setRetry((i) => i + 1)}>重载视图</Button></p>}
    <iframe className="pt-live-frame" ref={ref} title={view.title} sandbox="allow-scripts" /></>;
}

function LiveView({ story, view }: { story: StoryView; view: ViewManifest }) {
  const { fields, actions, data } = bindings(story, view);
  return <section className="pt-board pt-observe" data-view={view.id} data-view-revision={view.revisionId} data-view-stamp={effectiveOf(story)?.viewStamp}>
    <h4>{view.title}<small>{[view.mechanismId, view.revisionId].filter(Boolean).join(' · ')}</small></h4>
    {view.file || view.html ? <Resource story={story} view={view} /> : data !== undefined && <pre className="pt-lens-text">{typeof data === 'string' ? data : JSON.stringify(data, null, 2)}</pre>}
    {Object.entries(fields).map(([path, value]) => <div className="pt-pair is-long" key={path}><span>{path}</span><b>{typeof value === 'string' ? value : JSON.stringify(value) ?? '—'}</b></div>)}
    {actions.map((id) => {
      const action = story.card?.actions.find((one) => one.id === id);
      return action ? <ActionForm key={JSON.stringify([id, action.revisionId])} action={action} /> : <p key={id} className="pt-notice">当前版本没有动作 {id}</p>;
    })}
  </section>;
}

export function DynamicViews({ story }: { story: StoryView }) {
  const kit = useDesk((state) => state.kits[storyKitKey(story)]);
  const report = useDesk((state) => state.page.report);
  const page = report.story === story.id && report.effective?.stamp === effectiveOf(story)?.stamp && report.effective?.viewStamp === effectiveOf(story)?.viewStamp ? report : undefined;
  const views = story.dynamicViews ?? story.card?.dynamicViews ?? kit?.dynamicViews ?? page?.dynamicViews ?? [];
  const [active, setActive] = useState<string>();
  const [visited, setVisited] = useState<string[]>([]);
  const shown = views.some((view) => view.id === active);
  useEffect(() => {
    if (!shown || !active) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setActive(undefined); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [shown, active]);
  if (!story.card || !views.length) return null;
  return <div className="pt-dynamic">
    <nav className="pt-segment" aria-label="本局玩法">{views.map((view) => <button type="button" key={view.id} className={active === view.id ? 'is-on' : ''} aria-pressed={active === view.id} onClick={() => {
      setActive(active === view.id ? undefined : view.id);
      if (!visited.includes(view.id)) setVisited([...visited, view.id]);
    }}>{view.title}</button>)}</nav>
    <div className="pt-panel pt-live" hidden={!shown} role="region" aria-label="当前玩法">
      <Tap icon="close" tip="收起玩法" onClick={() => setActive(undefined)} />
      {views.filter((view) => visited.includes(view.id)).map((view) => <div className="pt-live-body" key={view.id} hidden={view.id !== active}>
        <Boundary name={view.title} reset={view.revisionId ?? view.id}><LiveView story={story} view={view} /></Boundary>
      </div>)}
    </div>
  </div>;
}
