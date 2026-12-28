/** Each NDJSON line is bounded. Large requests, snapshots and results span lines. */
import type { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { constants } from 'node:buffer';
import type { SandboxCheckpoint, SandboxProgress, SandboxRequest, SandboxResult } from './protocol';

export type Packet =
  | { type: 'run'; request: SandboxRequest; checkpoints: boolean }
  | SandboxProgress
  | { type: 'checkpoint'; checkpoint: SandboxCheckpoint }
  | { type: 'result'; result: Partial<SandboxResult> };

const frameBytes = 1024 * 1024;

export function* lines(packet: Packet): Generator<string> {
  const json = JSON.stringify(packet);
  if (Buffer.byteLength(json) < frameBytes) {
    yield json + '\n';
    return;
  }
  // A quoted UTF-16 code unit can take six bytes including the escape.
  const span = Math.floor((frameBytes - 128) / 6);
  for (let i = 0; i < json.length; i += span) {
    yield JSON.stringify({ type: 'part', data: json.slice(i, i + span), end: i + span >= json.length }) + '\n';
  }
}

export async function send(stream: Writable, packet: Packet): Promise<void> {
  for (const line of lines(packet)) if (!stream.write(line)) await once(stream, 'drain');
}

export async function* packets(stream: Readable): AsyncGenerator<Packet> {
  let frame = '';
  let payload = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream as AsyncIterable<string>) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start);
      frame += chunk.slice(start, end < 0 ? undefined : end);
      if (frame.length > frameBytes) throw new Error('沙箱通信帧过大');
      if (end < 0) break;
      if (Buffer.byteLength(frame) > frameBytes) throw new Error('沙箱通信帧过大');
      const item = JSON.parse(frame) as Packet | { type: 'part'; data: string; end: boolean };
      frame = '';
      start = end + 1;
      if (item.type === 'part') {
        if (typeof item.data !== 'string' || payload.length + item.data.length > constants.MAX_STRING_LENGTH) throw new Error('沙箱分片格式错误或超出运行时字符串容量');
        payload += item.data;
        if (!item.end) continue;
        const decoded = JSON.parse(payload) as Packet;
        payload = '';
        yield decoded;
      } else {
        if (payload) throw new Error('沙箱分片中断');
        yield item;
      }
    }
  }
  if (frame || payload) throw new Error('沙箱通信帧不完整');
}
