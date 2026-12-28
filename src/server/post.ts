/** The server's way to the courier. Without one every line has to be carried by hand, so not finding it is an ordinary answer. */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { alive, type Talk } from '../courier/host';
import { COURIER_FILE, type CourierCard, type ModelCatalog } from '../shared/courier';

/** Nobody is there to carry anything. */
export class Asleep extends Error { constructor() { super('信使没有在岗'); } }

export class Post {
  private readonly file: string;
  constructor(dataDir: string) { this.file = path.join(dataDir, COURIER_FILE); }

  private find(): CourierCard | null { try { const card = JSON.parse(readFileSync(this.file, 'utf8')) as CourierCard; return card.address && card.key && alive(card.pid) ? card : null; } catch { return null; } }
  get awake(): boolean { return this.find() !== null; }

  private ask<T>(job: string, body: object, timeout?: number): Promise<T> {
    const card = this.find();
    if (!card) return Promise.reject(new Asleep());
    return new Promise((resolve, reject) => {
      // No door behind the note, or the application took the courier away halfway. Whether the line still got there shows by itself: the conversation's hook reports what it hears.
      const lost = (error: NodeJS.ErrnoException) => reject(/ENOENT|ECONNREFUSED|ECONNRESET|EPIPE/.test(error.code ?? '') ? new Asleep() : error);
      const data = JSON.stringify(body);
      const request = http.request({ socketPath: card.address, path: job, method: 'POST', agent: false, timeout, headers: { 'x-courier-key': card.key, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (reply) => {
        const parts: Buffer[] = [];
        reply.on('data', (part: Buffer) => parts.push(part));
        reply.on('end', () => { try { const told = JSON.parse(Buffer.concat(parts).toString('utf8')) as { data?: T; error?: string }; if (told.error) reject(new Error(told.error)); else resolve(told.data as T); } catch (error) { reject(error as Error); } });
        reply.on('error', lost);
      });
      request.on('timeout', () => request.destroy(new Error('信使迟迟没有回来')));
      request.on('error', lost);
      request.end(data);
    });
  }

  look(id: string): Promise<Talk | null> { return this.ask('/look', { id }, 6000); }
  recent(): Promise<Talk[]> { return this.ask('/recent', {}, 8000); }
  models(refresh = false): Promise<ModelCatalog> { return this.ask('/models', { refresh }, 15_000); }
  async send(input: { to: string; phrase: string; model: string }): Promise<void> { await this.ask('/send', input); }
  open(input: { phrase: string; title: string; model: string; project: string; environment: string }): Promise<Talk> { return this.ask('/open', input); }
}
