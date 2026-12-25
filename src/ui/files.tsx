"use client";

import { File, FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { FILE_EXTENSIONS, MAX_FILE_MB, MAX_FILES } from "@/core/files/limits";
import { Button } from "./kit";
import { toast } from "./toast";

export interface Attached { id: string; fileName: string; mime: string; size: number }
interface Upload { key: string; name: string; done: Attached | null }

/** Where the files belong: each has its own address and its own rights. */
export type FileArea = "tickets" | "chat";
const fileUrl = (area: FileArea, id: string) => `/api/${area}/files/${id}`;
const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const accept = FILE_EXTENSIONS.map((e) => `.${e}`).join(",");

/** Uploads files while the message is still being written. `start`: files that are there already. */
export function useUploads(area: FileArea, start: Attached[] = []) {
  const [uploads, setUploads] = useState<Upload[]>(() => start.map((done) => ({ key: done.id, name: done.fileName, done })));
  // The files that were taken out again while they were on their way.
  const live = useRef(new Set<string>(start.map((f) => f.id)));
  const drop = (key: string) => {
    live.current.delete(key);
    setUploads((all) => all.filter((u) => u.key !== key));
  };
  const add = async (files: File[]) => {
    const room = MAX_FILES - live.current.size;
    if (files.length > room) toast.error(`A message can have ${MAX_FILES} files at most.`);
    await Promise.all(files.slice(0, Math.max(0, room)).map(async (file) => {
      if (file.size > MAX_FILE_MB * 1024 * 1024) return void toast.error(`"${file.name}" is larger than ${MAX_FILE_MB} MB.`);
      const key = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      live.current.add(key);
      setUploads((all) => [...all, { key, name: file.name, done: null }]);
      const res = await fetch(`/api/${area}/files?${new URLSearchParams({ name: file.name })}`, { method: "POST", body: file }).catch(() => null);
      const answer = await res?.json().catch(() => null) as (Attached & { error?: string }) | null;
      if (!live.current.has(key)) return;
      if (!res?.ok || !answer) {
        drop(key);
        return void toast.error(answer?.error ?? `"${file.name}" could not be uploaded. Try again.`);
      }
      setUploads((all) => all.map((u) => (u.key === key ? { ...u, done: answer } : u)));
    }));
  };
  const clear = () => {
    live.current.clear();
    setUploads([]);
  };
  return { area, uploads, add: (files: File[]) => void add(files), remove: drop, clear, busy: uploads.some((u) => !u.done), ids: uploads.flatMap((u) => u.done?.id ?? []) };
}
export type Uploads = ReturnType<typeof useUploads>;

/** For the box around a text field: pasted pictures and dropped files. */
export const fileEvents = (u: Uploads) => ({
  onPaste: (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    // Text copied from Word or Excel brings a picture of itself.
    if (!files.length || e.clipboardData.types.includes("text/plain")) return;
    e.preventDefault();
    u.add(files);
  },
  onDragOver: (e: DragEvent) => e.dataTransfer.types.includes("Files") && e.preventDefault(),
  onDrop: (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    u.add([...e.dataTransfer.files]);
  },
});

export function AttachButton({ uploads, compact }: { uploads: Uploads; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input} type="file" multiple hidden accept={accept} aria-label="Files"
        onChange={(e) => {
          uploads.add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <Button variant="ghost" size={compact ? "icon" : "md"} aria-label="Attach files" title={`Images, PDF, Office files, zip and short videos, up to ${MAX_FILE_MB} MB`} onClick={() => input.current?.click()}><Paperclip />{!compact && " Attach files"}</Button>
    </>
  );
}

const Thumb = ({ file, area }: { file: Attached; area: FileArea }) => (
  // eslint-disable-next-line @next/next/no-img-element -- behind the login
  <img src={`${fileUrl(area, file.id)}?thumb`} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
);
const isImage = (f: Attached) => f.mime.startsWith("image/");

/** The files of a message that isn't sent yet. */
export const UploadList = ({ uploads: u }: { uploads: Uploads }) => u.uploads.length > 0 && (
  <ul aria-label="Files to send" className="flex flex-wrap gap-2">
    {u.uploads.map(({ key, name, done }) => (
      <li key={key} className="type-hint flex max-w-full items-center gap-2 rounded-control border border-line-strong bg-surface-2 p-1 text-fg-2">
        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-control bg-surface-3">
          {!done ? <LoaderCircle size={14} className="animate-spin text-muted" /> : isImage(done) ? <Thumb file={done} area={u.area} /> : <FileText size={14} />}
        </span>
        <span className="max-w-40 truncate">{done?.fileName ?? name}</span>
        <span className="text-hint">{done ? sizeText(done.size) : "Uploading…"}</span>
        <button type="button" aria-label={`Remove ${name}`} onClick={() => u.remove(key)} className="rounded-control p-1 text-muted hover:bg-surface-3 hover:text-fg"><X size={14} aria-hidden /></button>
      </li>
    ))}
  </ul>
);

/** The files of a message: pictures as thumbnails, videos to play, and the rest to save. */
export function Attachments({ files, area }: { files: Attached[]; area: FileArea }) {
  if (!files.length) return null;
  const [images, videos, others] = [files.filter(isImage), files.filter((f) => f.mime.startsWith("video/")), files.filter((f) => !/^(image|video)\//.test(f.mime))];
  return (
    <div className="space-y-2">
      {images.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {images.map((f) => (
            <li key={f.id}>
              <a href={fileUrl(area, f.id)} target="_blank" rel="noreferrer" title={f.fileName} aria-label={`Open ${f.fileName}`} className="block size-28 overflow-hidden rounded-control border border-line-strong bg-surface-2 hover:border-brand"><Thumb file={f} area={area} /></a>
            </li>
          ))}
        </ul>
      )}
      {videos.map((f) => <video key={f.id} src={fileUrl(area, f.id)} controls preload="metadata" title={f.fileName} className="max-h-72 max-w-full rounded-control border border-line-strong bg-surface-2" />)}
      {others.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {others.map((f) => (
            <li key={f.id} className="max-w-full">
              <a href={fileUrl(area, f.id)} download={f.fileName} className="type-hint flex items-center gap-2 rounded-control border border-line-strong bg-surface-2 px-2 py-1.5 text-fg-2 hover:bg-surface-3 hover:text-fg">
                <File size={14} aria-hidden className="shrink-0 text-muted" /> <span className="max-w-56 truncate">{f.fileName}</span> <span className="num text-hint">{sizeText(f.size)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
