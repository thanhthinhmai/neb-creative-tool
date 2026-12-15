'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardHeader, Checkbox, Field, Input, Notice, PageHeader, PageShell, Select, Textarea, buttonClass, confirmDialog, toast } from '@/components/ui';
import { ModelPicker, useModelOptions } from '../ModelPicker';
import { channelLabel, useOwnChannels } from '../channels/ChannelPicker';

interface Row {
  line: number;
  videoLink: string;
  productName: string;
  productLink: string;
  photoLinks: string[];
  adKind: 'social' | 'ugc' | 'vsl' | null;
  name: string;
  brief: string;
  facts: string;
  imageModelText: string;
  videoModelText: string;
  imageModel: string | null;
  videoModel: string | null;
  autoApprove: boolean | null;
  /** The Channel column as written, and our channels it was matched to. */
  channelText: string;
  channelIds: string[];
  problems: string[];
}

const KIND_LABEL = { social: 'Social', ugc: 'UGC', vsl: 'VSL' } as const;

/** Kept in step with lib/social/importFile.ts SAMPLE_CSV (that one is what the server reads). */
const SAMPLE = [
  'Video link,Product name,Product link,Photo links,Kind,Video name,Notes,Image model,Video model,Auto approve,Channel',
  'https://www.tiktok.com/@shop/video/7300000000000000000,Linen shirt,https://example.com/products/linen-shirt,,Social,Linen shirt · summer,Light and breathable,Nano Banana 2.1,Omni 1.2 Flash,yes,@ourbrand',
  'https://www.instagram.com/reel/AbCdEf/,Ceramic mug,,https://example.com/mug-1.jpg https://example.com/mug-2.jpg,UGC,,,default,default,no,https://www.tiktok.com/@ourbrand | https://www.youtube.com/@ourbrand',
].join('\r\n');

function downloadSample() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + SAMPLE], { type: 'text/csv' }));
  a.download = 'video-import-sample.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/**
 * Many videos from a file (/create/import): each row a reference video and a product.
 * The rows are shown with what is wrong in each before anything starts; then each row is
 * cloned in turn — the next one starts when the one before has drawn its frames and waits
 * at its review (lib/social/batch.ts). Followed on the batch page.
 */
export function ImportCreate() {
  const router = useRouter();
  const models = useModelOptions();
  const ownChannels = useOwnChannels();
  const channelName = (id: string) => {
    const c = ownChannels?.find((x) => x.id === id);
    return c ? channelLabel(c) : 'a channel';
  };
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [name, setName] = useState('');
  const [adKind, setAdKind] = useState('social');
  const [notes, setNotes] = useState('');
  const [imageModel, setImageModel] = useState('default');
  const [videoModel, setVideoModel] = useState('default');
  const [autoApprove, setAutoApprove] = useState(false);

  async function read(file: File) {
    setReading(true);
    setFileName(file.name);
    const form = new FormData();
    form.append('file', file);
    const r = await fetch('/api/social/imports/parse', { method: 'POST', body: form }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setReading(false);
    if (!r?.ok) {
      setRows(null);
      return toast.error(j.error ?? 'Could not read the file.');
    }
    setRows(j.rows);
    setProblems(j.problems ?? []);
    // Rows with a problem start unticked: what is made is only what can be.
    setSkip(new Set((j.rows as Row[]).filter((x) => x.problems.length).map((x) => x.line)));
    if (!name) setName(file.name.replace(/\.(csv|xlsx)$/i, ''));
  }

  const chosen = (rows ?? []).filter((r) => !skip.has(r.line));
  const blocked = chosen.filter((r) => r.problems.length).length;
  /** Rows whose frames will be approved on their own (the clips then made, and paid for). */
  const autoCount = chosen.filter((r) => r.autoApprove ?? autoApprove).length;
  const modelName = (id: string | null, text: string, list: { id: string; label: string }[]) =>
    id ? (list.find((m) => m.id === id)?.label.replace(/^.*· /, '') ?? id) : text || null;

  async function start() {
    const ok = await confirmDialog({
      title: `Make ${chosen.length} video${chosen.length === 1 ? '' : 's'}?`,
      message: `They are made one at a time: each reference video is downloaded and analysed, its shots planned and its frames drawn, then it waits at its frame review and the next one starts. Frames are paid for as they are drawn.${
        autoCount
          ? autoCount === 1 && chosen.length === 1
            ? ' It presses Approve on its own as soon as it can (the checks and fixes done, even with a frame still flagged): its clips are made and paid for.'
            : autoCount === 1
              ? ' 1 of them presses Approve on its own as soon as it can (the checks and fixes done, even with a frame still flagged): its clips are made and paid for.'
              : ` ${autoCount} of them press Approve on their own as soon as they can (the checks and fixes done, even with a frame still flagged): their clips are made and paid for.`
          : ' No clip is made until its frames are approved.'
      }`,
      confirmLabel: 'Start',
    });
    if (!ok) return;
    setStarting(true);
    const r = await fetch('/api/social/imports', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, rows: chosen, options: { adKind, notes, imageProvider: imageModel, videoProvider: videoModel, autoApprove } }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setStarting(false);
    if (!r?.ok) return toast.error(j.error ?? 'Could not start the import.');
    toast.success('Import started — the videos are made one after another.');
    router.push(`/create/batch/${j.batchId}`);
  }

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Video Ads · import"
        title="Many videos from a file"
        description="A CSV or Excel file, one row per video: the reference video to remake and the product. The videos are made one at a time and each waits at its frame review."
        back={{ href: '/create', label: 'Video Ads' }}
        actions={
          <Button variant="secondary" onClick={downloadSample}>
            Download a sample file
          </Button>
        }
      />

      <Card className="mb-4">
        <CardHeader
          title="1 · The file"
          description={
            <>
              Columns: <b className="font-medium text-ink-2">Video link</b> (TikTok, Instagram, YouTube Shorts, Facebook), <b className="font-medium text-ink-2">Product name</b>,{' '}
              <b className="font-medium text-ink-2">Product link</b> (its page gives photos and facts) or <b className="font-medium text-ink-2">Photo links</b> (several, separated by spaces), and
              optionally Kind (Social / UGC / VSL), Video name, Notes, Facts, <b className="font-medium text-ink-2">Image model</b> and <b className="font-medium text-ink-2">Video model</b> (as the pickers name them, e.g. Nano Banana 2.1, Omni 1.2 Flash; empty or &quot;default&quot; = the choice below) and{' '}
              <b className="font-medium text-ink-2">Auto approve</b> (yes / no: when Approve can be pressed — frames drawn, nothing being redrawn, the checks and fixes done — the app presses it and the clips are made) and{' '}
              <b className="font-medium text-ink-2">Channel</b> (which of Our channels on Channels the video is meant for: its handle, e.g. @ourbrand, or its link; several separated by |). Vietnamese headers work too (Link video mẫu, Tên sản phẩm, Model ảnh, Model video, Tự duyệt, Kênh…). At most 100 rows.
            </>
          }
        />
        <label className={buttonClass('primary', 'md', 'cursor-pointer')}>
          {reading ? 'Reading…' : fileName ? `Choose another file (now: ${fileName})` : 'Choose a CSV or Excel file'}
          <input
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void read(f);
              e.target.value = '';
            }}
          />
        </label>
        {problems.length > 0 && (
          <Notice tone="warn" className="mt-3">
            {problems.join(' ')}
          </Notice>
        )}
      </Card>

      {rows && (
        <Card className="mb-4" padded={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
            <p className="text-subsection text-ink">2 · The videos</p>
            <span className="flex flex-wrap gap-1.5">
              <Badge tone="accent">{chosen.length} to make</Badge>
              {rows.length - chosen.length > 0 && <Badge>{rows.length - chosen.length} left out</Badge>}
              {rows.some((r) => r.problems.length) && <Badge tone="warn">{rows.filter((r) => r.problems.length).length} with a problem</Badge>}
            </span>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[1100px] text-left text-[13.5px]">
              <thead className="border-y border-line bg-subtle text-caption text-ink-3">
                <tr>
                  <th className="w-10 px-3 py-2" />
                  <th className="px-3 py-2">Row</th>
                  <th className="px-3 py-2">Reference video</th>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Photos</th>
                  <th className="px-3 py-2">Kind</th>
                  <th className="px-3 py-2">Models</th>
                  <th className="px-3 py-2">Auto approve</th>
                  <th className="px-3 py-2">Channels</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const on = !skip.has(r.line);
                  return (
                    <tr key={r.line} className={on ? '' : 'opacity-55'}>
                      <td className="px-3 py-2 align-top">
                        <input
                          type="checkbox"
                          aria-label={`Make row ${r.line}`}
                          checked={on}
                          disabled={r.problems.length > 0}
                          onChange={(e) =>
                            setSkip((cur) => {
                              const n = new Set(cur);
                              if (e.target.checked) n.delete(r.line);
                              else n.add(r.line);
                              return n;
                            })
                          }
                          className="size-4 accent-[var(--color-accent)]"
                        />
                      </td>
                      <td className="px-3 py-2 align-top tabular-nums text-ink-3">{r.line}</td>
                      <td className="max-w-[260px] px-3 py-2 align-top">
                        <span className="block truncate" title={r.videoLink}>
                          {r.videoLink || '—'}
                        </span>
                        {r.name && <span className="block truncate text-caption text-ink-3">{r.name}</span>}
                        {r.problems.length > 0 && <span className="mt-1 block text-caption text-danger">{r.problems.join('; ')}</span>}
                      </td>
                      <td className="max-w-[240px] px-3 py-2 align-top">
                        <span className="block truncate">{r.productName || <span className="text-ink-3">from its page</span>}</span>
                        {r.productLink && (
                          <span className="block truncate text-caption text-ink-3" title={r.productLink}>
                            {r.productLink}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 align-top text-ink-2">{r.photoLinks.length ? `${r.photoLinks.length} link${r.photoLinks.length === 1 ? '' : 's'}` : r.productLink ? 'from the page' : '—'}</td>
                      <td className="px-3 py-2 align-top text-ink-2">{r.adKind ? KIND_LABEL[r.adKind] : <span className="text-ink-3">default</span>}</td>
                      <td className="max-w-[200px] px-3 py-2 align-top text-ink-2">
                        <span className="block truncate" title="Image model">
                          {modelName(r.imageModel, r.imageModelText, models.image) ?? <span className="text-ink-3">image: default</span>}
                        </span>
                        <span className="block truncate text-caption" title="Video model">
                          {modelName(r.videoModel, r.videoModelText, models.video) ?? <span className="text-ink-3">video: default</span>}
                        </span>
                      </td>
                      <td className="px-3 py-2 align-top text-ink-2">
                        {r.autoApprove === null ? <span className="text-ink-3">default ({autoApprove ? 'yes' : 'no'})</span> : r.autoApprove ? 'Yes' : 'No'}
                      </td>
                      <td className="max-w-[220px] px-3 py-2 align-top text-ink-2">
                        {r.channelIds.length ? (
                          r.channelIds.map((id) => (
                            <span key={id} className="block truncate">
                              {channelName(id)}
                            </span>
                          ))
                        ) : (
                          <span className="text-ink-3">none</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {rows && (
        <Card>
          <CardHeader title="3 · For every video" description="A row's own Kind and Notes come first; these fill in what a row leaves empty." />
          <div className="grid gap-x-4 md:grid-cols-2">
            <Field label="Import name" hint="Shown on the batch page and in each video's name.">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </Field>
            <Field label="Kind (when a row gives none)">
              <Select value={adKind} onChange={(e) => setAdKind(e.target.value)}>
                <option value="social">Social</option>
                <option value="ugc">UGC</option>
                <option value="vsl">VSL</option>
              </Select>
            </Field>
            <ModelPicker variant="dropdown" title="Image model" name="import-image-model" options={models.image} value={imageModel} onChange={setImageModel} />
            <ModelPicker variant="dropdown" title="Video model" name="import-video-model" options={models.video} value={videoModel} onChange={setVideoModel} />
          </div>
          <Field label="Notes for every video" hint="An angle or facts the writer should know, added to each row's own notes.">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={600} />
          </Field>
          <Checkbox
            className="mt-2"
            checked={autoApprove}
            onChange={(e) => setAutoApprove(e.target.checked)}
            label="Auto approve (rows whose file says neither): press Approve for me as soon as it can be pressed, so the clips are made"
          />
          {autoCount > 0 && (
            <Notice tone="warn" className="mt-3">
              {autoCount} video{autoCount === 1 ? '' : 's'} will go on to the clips on {autoCount === 1 ? 'its' : 'their'} own as soon as Approve can be pressed — after the automatic checks and fixes, even with a frame still flagged. Clips are most of the cost.
            </Notice>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button size="lg" variant="accent" disabled={starting || !chosen.length || blocked > 0} onClick={() => void start()}>
              {starting ? 'Starting…' : `✦ Make ${chosen.length} video${chosen.length === 1 ? '' : 's'}, one at a time`}
            </Button>
            {!chosen.length && <span className="text-[13.5px] text-ink-3">Tick at least one row without a problem.</span>}
          </div>
        </Card>
      )}
    </PageShell>
  );
}
