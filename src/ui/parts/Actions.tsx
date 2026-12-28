/** Parameter editing is shared by the check drawer and every mechanism panel. */
import { redact } from '../../sandbox/diagnostics';
import { useRef, useState } from 'react';
import type { ActionView, CheckRecord, Json } from '../../shared/api';
import { Area, Button, Field, Pick } from './basic';
import { LinkDown } from '../bridge/link';
import { desk, effectiveOf, useDesk } from '../store/desk';

type FieldSpec = { type?: string; description?: string; enum?: Json[] };
export function ActionForm({ action, onDone }: { action: ActionView; onDone?: (answer: CheckRecord) => void }) {
  const story = useDesk((state) => state.story!);
  const schema = action.parameters as { properties?: Record<string, FieldSpec>; required?: string[] } | null;
  const fields = Object.entries(schema?.properties ?? {});
  const [values, setValues] = useState<Record<string, string>>({});
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [answer, setAnswer] = useState<CheckRecord>();
  const active = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState<{ scope: string; opId: string; params: Json }>();
  const scope = JSON.stringify([story.id, story.head, story.staged?.token, effectiveOf(story)?.stamp, action.id, action.revisionId]);
  const retry = unconfirmed?.scope === scope ? unconfirmed : undefined;
  const run = async () => {
    if (active.current) return;
    active.current = true;
    setBusy(true); setProblem(''); setAnswer(undefined);
    try {
      const params: Json = retry ? retry.params : raw.trim() ? JSON.parse(raw) : Object.fromEntries(fields.flatMap(([key, field]) => {
        const text = values[key];
        if (text === undefined || text === '') return [];
        if (field.enum?.length || ['array', 'object', 'boolean', 'number', 'integer'].includes(field.type ?? '')) {
          try { return [[key, JSON.parse(text)]]; } catch { throw new Error(`请检查「${field.description || key}」的格式`); }
        }
        return [[key, text]];
      }));
      const opId = retry?.opId ?? crypto.randomUUID();
      try {
        const result = await desk.check(story, { action: action.id, params, opId });
        setUnconfirmed(undefined);
        setAnswer(result); onDone?.(result);
      } catch (error) {
        setUnconfirmed(error instanceof LinkDown ? { scope, opId, params } : undefined);
        throw error;
      }
    } catch (error) { setProblem(redact((error as Error).message)); }
    finally { active.current = false; setBusy(false); }
  };
  return <details className="pt-record pt-action" data-action={action.id} data-revision-id={action.revisionId} data-mechanism={action.mechanismId}><summary><b>{action.title}</b><small>{action.mechanismId}</small></summary>
    <div>{action.description && <p>{action.description}</p>}
      <small className="pt-dim">{[action.id, action.revisionId && `修订 ${action.revisionId}`].filter(Boolean).join(' · ')}</small>
      <fieldset className="pt-action-fields" disabled={busy || !!retry}>
      {fields.map(([key, field]) => {
        const label = (field.description || key) + (schema?.required?.includes(key) ? ' *' : '');
        const choices = field.enum ?? (field.type === 'boolean' ? [true, false] : []);
        const props = { label, value: values[key] ?? '', onChange: (value: string) => setValues({ ...values, [key]: value }) };
        return choices.length ? <Pick key={key} {...props} options={[{ value: '', label: '选一个' }, ...choices.map((item) => ({ value: JSON.stringify(item), label: typeof item === 'string' ? item : JSON.stringify(item) }))]} />
          : <Field key={key} {...props} placeholder={field.type} />;
      })}
      <details><summary>完整参数 · JSON</summary><Area label="填写后以这里为准" value={raw} onChange={setRaw} placeholder="{}" /></details>
      </fieldset>
      {retry && <p className="pt-dim">尚未收到回执。可用原操作号和原参数重试，避免重复结算。</p>}
      <div className="pt-row"><Button small kind="main" disabled={busy} onClick={() => void run()}>{busy ? '执行中…' : retry ? '重试原操作' : '执行'}</Button>
        {retry && <Button small disabled={busy} onClick={() => { setUnconfirmed(undefined); setProblem(''); }}>作为新操作填写</Button>}</div>
      {problem && <p role="alert" className="pt-bad">{problem}</p>}
      {answer && !onDone && <p role="status">{answer.result} {answer.detail}</p>}
    </div>
  </details>;
}
