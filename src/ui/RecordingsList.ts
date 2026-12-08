/** Renders the stored recordings as DaisyUI cards with inline playback, MP3
 *  download, and delete, plus the button for uploading an audio file. View-only:
 *  it calls injected handlers and reflects loading state; it owns no storage,
 *  decoding, or encoding logic. */

import { byId, setVisible } from '../lib/dom';
import { formatElapsed, formatRecordingName } from '../lib/time';
import type { StoredRecording } from '../lib/types';

export interface RecordingHandlers {
  /** Re-analyze the clip and load it into the page graphs; spinner until done. */
  onPreview(id: string): Promise<void>;
  /** Encode + download as MP3; the view shows a spinner until it resolves. */
  onDownload(id: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  /** Analyze a file the user picked and add it to the list; spinner until done. */
  onUpload(file: File): Promise<void>;
}

/** The time shown under a recording's name, labelled by what it actually is.
 *  A take made here was recorded when it was created. An upload was recorded
 *  when its file's metadata says — and if the file doesn't say, the only time
 *  known is when it was uploaded, so that is shown and named as such rather than
 *  passed off as a recording time. */
function creationTime(rec: StoredRecording): { label: string; at: Date } {
  if (rec.source === 'uploaded' && rec.recordedAt === undefined) {
    return { label: 'Uploaded', at: new Date(rec.createdAt) };
  }
  return { label: 'Recorded', at: new Date(rec.recordedAt ?? rec.createdAt) };
}

export class RecordingsList {
  private readonly listEl = byId<HTMLUListElement>('recordings-list');
  private readonly emptyEl = byId('recordings-empty');
  private readonly countEl = byId('recordings-count');
  private readonly uploadBtn = byId<HTMLButtonElement>('upload-btn');
  private readonly uploadInput = byId<HTMLInputElement>('upload-input');
  private objectUrls: string[] = [];

  constructor(private readonly handlers: RecordingHandlers) {
    this.uploadBtn.addEventListener('click', () => this.uploadInput.click());
    this.uploadInput.addEventListener('change', () => {
      const file = this.uploadInput.files?.[0];
      // Clear the choice so picking the same file again still fires `change`.
      this.uploadInput.value = '';
      if (file) void this.withLoading(this.uploadBtn, () => this.handlers.onUpload(file));
    });
  }

  render(recordings: StoredRecording[]): void {
    this.revokeUrls();
    this.listEl.replaceChildren();

    this.countEl.textContent = String(recordings.length);
    const hasAny = recordings.length > 0;
    setVisible(this.emptyEl, !hasAny);
    setVisible(this.listEl, hasAny);

    for (const rec of recordings) {
      this.listEl.appendChild(this.renderCard(rec));
    }
  }

  private renderCard(rec: StoredRecording): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'card card-compact bg-base-200';
    li.dataset['id'] = rec.id;

    const body = document.createElement('div');
    body.className = 'card-body gap-2';
    li.appendChild(body);

    // Header row: name, when it was created underneath, and the duration.
    const header = document.createElement('div');
    header.className = 'flex items-start justify-between gap-2';
    const heading = document.createElement('div');
    heading.className = 'flex min-w-0 flex-col';
    const title = document.createElement('span');
    title.className = 'font-medium text-sm truncate';
    title.textContent = rec.name;
    title.title = rec.name;
    heading.appendChild(title);
    const created = creationTime(rec);
    const when = document.createElement('time');
    when.className = 'text-xs opacity-60 truncate';
    when.dateTime = created.at.toISOString();
    when.textContent = `${created.label} ${formatRecordingName(created.at)}`;
    heading.appendChild(when);
    header.appendChild(heading);

    const meta = document.createElement('span');
    meta.className = 'text-xs opacity-60 whitespace-nowrap';
    meta.textContent = formatElapsed(rec.durationMs);
    header.appendChild(meta);
    body.appendChild(header);

    if (rec.gender) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-sm badge-outline self-start';
      badge.textContent = `${rec.gender.label} · ${rec.gender.medianF0} Hz`;
      body.appendChild(badge);
    }

    // Playback.
    const url = URL.createObjectURL(rec.blob);
    this.objectUrls.push(url);
    const audio = document.createElement('audio');
    audio.controls = true;
    // Duration is written into the WebM header at capture time (see AudioCapture),
    // so the native seek bar works without any client-side seek hacks.
    audio.preload = 'metadata';
    audio.src = url;
    audio.className = 'w-full h-9';
    body.appendChild(audio);

    // Actions.
    const actions = document.createElement('div');
    actions.className = 'join self-end';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-sm btn-secondary join-item';
    previewBtn.textContent = 'Preview';
    previewBtn.setAttribute('aria-label', `Preview ${rec.name} in the graphs`);
    previewBtn.addEventListener('click', () => {
      void this.withLoading(previewBtn, () => this.handlers.onPreview(rec.id));
    });
    actions.appendChild(previewBtn);

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn btn-sm btn-primary join-item';
    downloadBtn.textContent = 'MP3';
    downloadBtn.setAttribute('aria-label', `Download ${rec.name} as MP3`);
    downloadBtn.addEventListener('click', () => {
      void this.withLoading(downloadBtn, () => this.handlers.onDownload(rec.id));
    });
    actions.appendChild(downloadBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-sm btn-ghost join-item';
    deleteBtn.textContent = 'Delete';
    deleteBtn.setAttribute('aria-label', `Delete ${rec.name}`);
    deleteBtn.addEventListener('click', () => {
      void this.handlers.onDelete(rec.id);
    });
    actions.appendChild(deleteBtn);

    body.appendChild(actions);
    return li;
  }

  private async withLoading(btn: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
    // Keep the button's own nodes (it may hold an icon, not just text).
    const original = [...btn.childNodes];
    btn.disabled = true;
    btn.classList.add('loading', 'loading-spinner');
    btn.replaceChildren();
    try {
      await action();
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading', 'loading-spinner');
      btn.replaceChildren(...original);
    }
  }

  private revokeUrls(): void {
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls = [];
  }
}
