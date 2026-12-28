/** Full story snapshots are distinct from manuscript and chat exports. */
import { useState } from 'react';
import type { AppApi, BackupView, StoryView } from '../../shared/api';
import { Button, Field, Pick } from './basic';
import { desk, useDesk } from '../store/desk';

function Receipt({ data, title }: { data: BackupView; title: string }) {
  return <div className="pt-memo">
    <b>{title} · {data.bytes.toLocaleString()} 字节</b>
    <code>{data.file}</code>
    {data.packVersions?.length ? <small>卡包版本 {data.packVersions.join('、')}</small> : null}
    {data.warnings?.map((line, i) => <p className="pt-notice" key={i}>{line}</p>)}
    <Button small kind="quiet" icon="copy" onClick={() => void desk.copyOut(data.file)}>复制路径</Button>
  </div>;
}
export function Backup({ story }: { story?: StoryView }) {
  const library = useDesk((state) => state.library!);
  const [pick, setPick] = useState('');
  const [file, setFile] = useState('');
  const [title, setTitle] = useState('');
  const [working, setWorking] = useState('');
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState<BackupView>();
  const [copy, setCopy] = useState<AppApi['story.restore']['out']>();
  const selected = story?.id ?? (library.sessions.some((item) => item.id === pick) ? pick : library.active ?? library.sessions[0]?.id);
  const submit = async (restore: boolean) => {
    setProblem(''); setWorking(restore ? '正在恢复到独立副本…' : '正在写入备份…');
    try {
      if (restore) {
        const result = await desk.call('story.restore', { file: file.trim().replace(/^"|"$/g, ''), ...(title.trim() ? { title: title.trim() } : {}) });
        setCopy(result);
        await desk.sync();
      } else if (selected) {
        const data = await desk.call('story.backup', { story: selected });
        setSaved(data); setFile(data.file); setCopy(undefined); desk.saved(data.file);
      }
    } catch (error) { setProblem((error as Error).message); }
    finally { setWorking(''); }
  };
  return <details className="pt-record pt-observe pt-backup">
    <summary><b>完整备份与副本恢复</b><small>{story?.upgradeSnapshot ? '已有升级前快照' : '保留原档'}</small></summary>
    <div>
      <p className="pt-dim">完整备份包含故事、分支、附件、卡包版本和本局修订。恢复会创建一份独立的故事，原故事仍可继续。</p>
      {story?.upgradeSnapshot && <Receipt data={story.upgradeSnapshot} title="升级前数据库快照" />}
      {!story && library.sessions.length > 0 && <Pick label="要备份的故事" value={selected ?? ''} onChange={setPick} options={library.sessions.map((item) => ({ value: item.id, label: item.title }))} />}
      {selected && <Button small icon="save" disabled={!!working} onClick={() => void submit(false)}>创建完整备份</Button>}
      {saved && <Receipt data={saved} title="已备份" />}
      <Field label="完整备份的本机路径" value={file} onChange={(value) => { setFile(value); setCopy(undefined); }} />
      <Field label="副本名称（可选）" value={title} onChange={setTitle} />
      <Button small kind="main" icon="load" disabled={!!working || !file.trim()} onClick={() => void submit(true)}>恢复为副本</Button>
      {working && <p role="status">{working}</p>}
      {problem && <p role="alert" className="pt-notice">{problem}</p>}
      {copy && <div className="pt-memo"><b>独立副本已创建</b>{copy.warnings?.map((line, i) => <p role="alert" className="pt-notice" key={i}>{line}</p>)}
        <Button small icon="book" onClick={() => void desk.open(copy.id)}>打开副本</Button>
      </div>}
    </div>
  </details>;
}
