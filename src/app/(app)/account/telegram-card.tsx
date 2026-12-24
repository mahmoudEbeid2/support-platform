"use client";

import { ExternalLink, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { connectTelegramAction, disconnectTelegramAction, testTelegramAction } from "@/core/telegram/actions";
import { ActionButton } from "@/ui/form";
import { Badge, Button, Card, buttonStyle } from "@/ui/kit";
import { toast } from "@/ui/toast";

export function TelegramCard({ configured, connected }: { configured: boolean; connected: boolean }) {
  const router = useRouter();
  const [link, setLink] = useState<string>();
  const [pending, start] = useTransition();
  const waiting = Boolean(link) && !connected;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [waiting, router]);
  const connect = () => start(async () => {
    const answer = await connectTelegramAction();
    if (answer.error) toast.error(answer.error);
    else setLink(answer.link);
  });
  return (
    <Card title={<span className="flex items-center gap-2">Telegram {connected && <Badge tone="ok" icon={Send}>Connected</Badge>}</span>} hint="Your own notifications, in a private chat with our bot">
      {connected ? (
        <div className="flex flex-wrap gap-2">
          <ActionButton action={testTelegramAction}>Send test</ActionButton>
          <ActionButton variant="danger" action={disconnectTelegramAction} done="Disconnected." title="Disconnect Telegram?" confirm="Your own notifications don't go to Telegram any more. You can connect it again.">Disconnect</ActionButton>
        </div>
      ) : !configured ? <p className="text-muted">Not set up on this server. An admin has to set TELEGRAM_BOT_TOKEN in .env.</p>
        : link ? (
          <div className="space-y-3">
            <p className="text-fg-2">Open the bot and press Start. This page changes by itself when it worked. The link works once, for 15 minutes.</p>
            <a href={link} target="_blank" rel="noreferrer" className={buttonStyle()}><ExternalLink /> Open Telegram</a>
          </div>
        ) : <Button variant="secondary" disabled={pending} onClick={connect}>{pending ? "Working…" : "Connect Telegram"}</Button>}
    </Card>
  );
}
