/** Folders and loose files on their way into one archive, so what lies where is not lost on the way. */
import { zip } from 'fflate';

export interface Dropped { path: string; file: File }

const fileOf = (entry: FileSystemFileEntry): Promise<File> => new Promise((resolve, reject) => { entry.file(resolve, reject); });
/** A folder hands out its contents a hundred at a time, until it hands out none. */
async function inside(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) { const some = await new Promise<FileSystemEntry[]>((resolve, reject) => { reader.readEntries(resolve, reject); }); if (!some.length) return all; all.push(...some); }
}
async function walk(entry: FileSystemEntry): Promise<Dropped[]> {
  if (entry.isFile) return [{ path: entry.fullPath.replace(/^\/+/, ''), file: await fileOf(entry as FileSystemFileEntry) }];
  return (await Promise.all((await inside(entry as FileSystemDirectoryEntry)).map(walk))).flat();
}
/** Everything let go over the page, folders walked through. To be called while the event is being handled: afterwards the browser has forgotten it. */
export function dropped(data: DataTransfer): Promise<Dropped[]> {
  const entries = [...data.items].flatMap((item) => (item.kind === 'file' ? item.webkitGetAsEntry?.() ?? [] : []));
  if (!entries.some((entry) => entry.isDirectory)) return Promise.resolve([...data.files].map((file) => ({ path: file.name, file })));
  return Promise.all(entries.map(walk)).then((all) => all.flat());
}
export const chosen = (files: readonly File[]): Dropped[] => files.map((file) => ({ path: file.webkitRelativePath || file.name, file }));

const packed = ({ path }: Dropped): boolean => /\.(?:zip|cbz)$/i.test(path);
/** Every archive goes by itself, whatever is loose goes together. */
export const parcels = (items: readonly Dropped[]): Dropped[][] => { const loose = items.filter((item) => !packed(item)); return [...items.filter(packed).map((item) => [item]), ...(loose.length ? [loose] : [])]; };
/** One archive as it is, anything else put into one. Pictures are packed already, so nothing is squeezed again. */
export async function bundled(items: readonly Dropped[]): Promise<File> {
  const [first] = items;
  if (items.length === 1 && packed(first!)) return first!.file;
  const parts = Object.fromEntries(await Promise.all(items.map(async ({ path, file }) => [path, new Uint8Array(await file.arrayBuffer())] as const)));
  const data = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => { zip(parts, { level: 0 }, (error, made) => (error ? reject(error) : resolve(made as Uint8Array<ArrayBuffer>))); });
  const shared = first!.path.split('/').length > 1 ? first!.path.split('/')[0]! : items.length === 1 ? first!.path : `${items.length} 个文件`;
  return new File([data], `${shared}.zip`, { type: 'application/zip' });
}
