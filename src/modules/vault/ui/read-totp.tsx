"use client";

import { ImageUp } from "lucide-react";
import { useRef, useState, type ClipboardEvent } from "react";
import { Button, Field, Input, Notice } from "@/ui/kit";
import { readTotp, type TotpRead } from "../otpauth";

/** Finds the QR code of a picture, without sending the picture anywhere. */
async function readQr(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That file isn't a picture we can open.");
  });
  const { default: jsQR } = await import("jsqr");
  // A photo of a phone is easier to read smaller, a small screenshot as it is.
  for (const max of [1600, 800, 400]) {
    const scale = Math.min(1, max / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale))];
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    // A transparent QR code is black on nothing.
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(data, width, height);
    if (found?.data) return found.data;
  }
  throw new Error("No QR code found in the picture. Try a sharper one, with only the code in it.");
}

/** A picture, a link or a key. The text is read here and only what is needed goes on. */
export function ReadTotp({ onRead, many }: { onRead: (read: TotpRead) => void; /** Only for exports from an app, several at once. */ many?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const typed = useRef<HTMLInputElement>(null);
  const read = (text: string) => {
    try {
      onRead(readTotp(text));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const pictures = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      for (const f of files) onRead(readTotp(await readQr(f)));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    void pictures(files);
  };
  return (
    <div className="space-y-4" onPaste={paste} onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault();
      void pictures([...e.dataTransfer.files]);
    }}>
      <button type="button" disabled={busy} onClick={() => file.current?.click()} className="flex w-full flex-col items-center gap-1 rounded-control border border-dashed border-line-strong bg-surface-2 px-4 py-6 text-center text-muted hover:text-fg disabled:opacity-50">
        <ImageUp size={20} aria-hidden />
        <span className="type-label text-fg">{busy ? "Reading…" : "Choose a picture of the QR code"}</span>
        <span className="type-hint">Or drop it here, or paste a screenshot. It is read in your browser and not uploaded.</span>
      </button>
      <input ref={file} type="file" accept="image/*" multiple={many} hidden aria-label="Picture of the QR code" onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        void pictures(files);
      }} />
      <Field label={many ? "Or the text of the QR code" : "Or the setup key or link"}>
        <Input ref={typed} autoComplete="off" spellCheck={false} maxLength={8000} placeholder={many ? "otpauth-migration://…" : "ABCD EFGH IJKL MNOP or otpauth://…"} className="num" onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          read(e.currentTarget.value);
        }} />
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      <Button variant="secondary" disabled={busy} onClick={() => read(typed.current?.value ?? "")}>Read it</Button>
    </div>
  );
}
