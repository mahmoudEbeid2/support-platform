"use client";

import { Play, Volume2, VolumeX } from "lucide-react";
import { CATEGORY_LABELS, type NewsCategory } from "@/core/notifications/categories";
import { Badge, Button, Card, Switch } from "@/ui/kit";
import { NewsIcon } from "@/ui/news";
import { play, saveSound, useSound, type Sound } from "@/ui/sound";
import { SOUND_DEFAULTS } from "@/ui/sound-rules";
import { toast } from "@/ui/toast";

const SOUNDS: { sound: Sound; label: string; hint: string }[] = [
  { sound: "critical", label: "Critical", hint: "A site is down, or someone opens too many passwords" },
  { sound: "warning", label: "Warning", hint: "A site is slow, something expires, pages disappeared" },
  { sound: "info", label: "Info", hint: "Tickets, mentions and design updates" },
  { sound: "tick", label: "Message", hint: "In the chat channel you have open" },
];

const preview = async (sound: Sound) => {
  if (!(await play(sound))) toast.error("The browser didn't let us play it. Check that this tab isn't muted.");
};

/** Kept in this browser, so there is nothing to save on the server. */
export function SoundCard({ categories, quiet }: { categories: NewsCategory[]; quiet: { from: string; to: string } }) {
  const known = useSound();
  const s = known ?? SOUND_DEFAULTS;
  const on = s.on === true;
  const row = "flex items-start justify-between gap-4 py-3";
  return (
    <Card title={<span className="flex items-center gap-2">Sound {known && (on ? <Badge tone="ok" icon={Volume2}>On</Badge> : <Badge tone="off" icon={VolumeX}>Off</Badge>)}</span>} hint="Only for this browser, while the app is open in it">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <label className="flex items-center gap-3"><Switch checked={on} disabled={!known} onChange={(e) => saveSound({ on: e.target.checked })} /> <span className="type-label">Play sounds</span></label>
          <label className="flex min-w-56 flex-1 items-center gap-3">
            <span className="type-label">Volume</span>
            <input type="range" min={0} max={100} step={5} value={s.volume} disabled={!on} onChange={(e) => saveSound({ volume: Number(e.target.value) })} className="h-9 min-w-0 flex-1 accent-brand disabled:opacity-50" />
            <span className="num w-10 text-end text-muted">{s.volume}%</span>
          </label>
        </div>
        <ul className="divide-y divide-line border-y border-line">
          {SOUNDS.map(({ sound, label, hint }) => (
            <li key={sound} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0"><p className="type-label">{label}</p><p className="type-hint text-hint">{hint}</p></div>
              <div className="flex shrink-0 items-center gap-3">
                {sound === "tick" && <Switch aria-label="Play a sound for each message in the open channel" checked={s.tick} disabled={!on} onChange={(e) => saveSound({ tick: e.target.checked })} />}
                <Button variant="secondary" aria-label={`Preview: ${label}`} onClick={() => void preview(sound)}><Play /> Preview</Button>
              </div>
            </li>
          ))}
        </ul>
        <fieldset disabled={!on} className="disabled:opacity-60">
          <legend className="type-label">With a sound</legend>
          <div className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {categories.map((c) => (
              <label key={c} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2"><NewsIcon category={c} /> {CATEGORY_LABELS[c].label}</span>
                <Switch checked={!s.off.includes(c)} onChange={(e) => saveSound({ off: e.target.checked ? s.off.filter((x) => x !== c) : [...s.off, c] })} />
              </label>
            ))}
          </div>
        </fieldset>
        <div className="divide-y divide-line border-t border-line">
          <label className={row}>
            <span><span className="type-label block">Repeat critical until acknowledged</span><span className="type-hint block text-hint">Every 15 seconds, until someone presses “I&apos;m on it”, you open it, or it is solved.</span></span>
            <Switch checked={s.repeat} disabled={!on} onChange={(e) => saveSound({ repeat: e.target.checked })} />
          </label>
          <label className={row}>
            <span><span className="type-label block">Mute during quiet hours</span><span className="type-hint block text-hint">{quiet.from ? <>From <span className="num">{quiet.from}</span> to <span className="num">{quiet.to}</span>. Critical ones still play.</> : "No quiet hours are set in this workspace. Critical ones would still play."}</span></span>
            <Switch checked={s.quiet} disabled={!on} onChange={(e) => saveSound({ quiet: e.target.checked })} />
          </label>
        </div>
      </div>
    </Card>
  );
}
