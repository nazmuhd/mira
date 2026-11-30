/* Comments, reactions, stickers, timer and embed helpers. */

import {
  state,
  getObject,
  setSelection,
} from './state.js';
import {
  addObject,
  createComment,
  createSticker,
  createEmbed,
  removeIds,
} from './board.js';
import { getViewportSize, screenToWorld } from './camera.js';
import { commit } from './history.js';
import { openModal, closeModal, openPopover, closePopover, isPopoverOpen } from './ui/menus.js';
import { activatePanel, deactivatePanel, registerPanel } from './ui/panels.js';
import { toast } from './ui/toast.js';
import { ic, hydrateIcons, escapeHtml } from './lib.js';

/* -------------------------------------------------------------------------- */
/* Comments                                                                   */
/* -------------------------------------------------------------------------- */

export function openCommentThread(comment) {
  if (!comment || comment.type !== 'comment') return;
  const replies = comment.replies || [];
  const body = `
    <div class="comment-meta">${escapeHtml(comment.author || 'You')} · ${escapeHtml(timeAgo(comment.createdAt))}</div>
    ${
      comment.text
        ? `<div class="comment-text">${escapeHtml(comment.text)}</div>`
        : `<textarea class="comment-input" data-comment-body placeholder="Write a comment…"></textarea>`
    }
    ${
      replies.length
        ? `<div class="comment-replies">${replies
            .map(
              (reply) => `<div class="comment-reply">
                <div class="comment-meta">${escapeHtml(reply.author || 'You')} · ${escapeHtml(timeAgo(reply.createdAt))}</div>
                <div>${escapeHtml(reply.text)}</div>
              </div>`,
            )
            .join('')}</div>`
        : ''
    }
    <div class="comment-add">
      <textarea class="comment-input" data-comment-reply placeholder="Reply…"></textarea>
      <button class="btn btn-secondary btn-sm" data-comment-add>Add reply</button>
    </div>`;
  openModal({
    title: 'Comment',
    subtitle: comment.resolved ? 'Resolved thread' : 'Local comment thread',
    body,
    footer: `
      <button class="btn btn-ghost" data-comment-delete>Delete</button>
      <button class="btn btn-secondary" data-comment-resolve>${comment.resolved ? 'Reopen' : 'Resolve'}</button>
      <button class="btn btn-primary" data-comment-save>Save</button>`,
    onMount: (root) => {
      const bodyInput = root.querySelector('[data-comment-body]');
      const replyInput = root.querySelector('[data-comment-reply]');
      const save = () => {
        if (bodyInput) comment.text = bodyInput.value.trim();
        closeModal();
        commit();
      };
      root.querySelector('[data-comment-save]')?.addEventListener('click', save);
      root.querySelector('[data-comment-add]')?.addEventListener('click', () => {
        const text = replyInput?.value.trim();
        if (!text) return;
        comment.replies.push({ text, author: 'You', createdAt: Date.now() });
        if (bodyInput) comment.text = bodyInput.value.trim();
        closeModal();
        commit();
        openCommentThread(comment);
      });
      root.querySelector('[data-comment-resolve]')?.addEventListener('click', () => {
        comment.resolved = !comment.resolved;
        if (bodyInput) comment.text = bodyInput.value.trim();
        closeModal();
        commit();
        if (!comment.resolved) openCommentThread(comment);
      });
      root.querySelector('[data-comment-delete]')?.addEventListener('click', () => {
        closeModal();
        removeIds([comment.id]);
        commit();
      });
      requestAnimationFrame(() => (bodyInput || replyInput)?.focus());
    },
  });
}

function timeAgo(timestamp) {
  const delta = Math.max(0, Date.now() - (timestamp || Date.now()));
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function createCommentAt(x, y) {
  const comment = createComment(x, y);
  addObject(comment);
  setSelection([comment.id]);
  commit();
  openCommentThread(comment);
  return comment;
}

/* -------------------------------------------------------------------------- */
/* Timer                                                                      */
/* -------------------------------------------------------------------------- */

let timerPanel = null;
let timerRemaining = 300;
let timerHandle = 0;
let timerRunning = false;

function closeTimer() {
  if (timerPanel) timerPanel.hidden = true;
  document.getElementById('timerBtn')?.classList.remove('is-active');
  deactivatePanel('timer');
}

export function toggleTimer() {
  const button = document.getElementById('timerBtn');
  if (timerPanel && !timerPanel.hidden) {
    closeTimer();
    return;
  }
  activatePanel('timer');
  if (!timerPanel) {
    timerPanel = document.createElement('div');
    timerPanel.className = 'timer-panel';
    timerPanel.innerHTML = `
      <div class="timer-head"><span class="timer-label">${ic('timer', 14)} Timer</span><button class="layer-act" data-timer-close aria-label="Close timer">${ic('x', 14)}</button></div>
      <div class="timer-display" data-timer-display>05:00</div>
      <div class="timer-actions">
        <button class="btn btn-secondary btn-sm" data-timer-minus>-1m</button>
        <button class="btn btn-primary btn-sm" data-timer-toggle>Start</button>
        <button class="btn btn-secondary btn-sm" data-timer-plus>+1m</button>
        <button class="layer-act" data-timer-reset aria-label="Reset timer">${ic('refresh', 14)}</button>
      </div>`;
    document.getElementById('app').appendChild(timerPanel);

    const display = timerPanel.querySelector('[data-timer-display]');
    const toggle = timerPanel.querySelector('[data-timer-toggle]');
    const update = () => {
      const total = Math.max(0, timerRemaining);
      const minutes = Math.floor(total / 60).toString().padStart(2, '0');
      const seconds = Math.floor(total % 60).toString().padStart(2, '0');
      display.textContent = `${minutes}:${seconds}`;
      toggle.textContent = timerRunning ? 'Pause' : 'Start';
    };
    const tick = () => {
      if (!timerRunning) return;
      timerRemaining = Math.max(0, timerRemaining - 1);
      update();
      if (timerRemaining === 0) {
        timerRunning = false;
        clearInterval(timerHandle);
        toggle.textContent = 'Start';
        toast('Timer finished', { type: 'success', duration: 4000 });
      }
    };
    toggle.addEventListener('click', () => {
      timerRunning = !timerRunning;
      clearInterval(timerHandle);
      if (timerRunning) timerHandle = setInterval(tick, 1000);
      update();
    });
    timerPanel.querySelector('[data-timer-minus]')?.addEventListener('click', () => {
      timerRemaining = Math.max(0, timerRemaining - 60);
      update();
    });
    timerPanel.querySelector('[data-timer-plus]')?.addEventListener('click', () => {
      timerRemaining += 60;
      update();
    });
    timerPanel.querySelector('[data-timer-reset]')?.addEventListener('click', () => {
      timerRunning = false;
      clearInterval(timerHandle);
      timerRemaining = 300;
      update();
    });
    timerPanel.querySelector('[data-timer-close]')?.addEventListener('click', closeTimer);
    update();
  }
  timerPanel.hidden = false;
  button?.classList.add('is-active');
}

/* -------------------------------------------------------------------------- */
/* Reactions & stickers                                                       */
/* -------------------------------------------------------------------------- */

const REACTIONS = ['😀', '👍', '❤️', '🎉', '👏', '🔥', '😮', '😂'];
const STICKERS = ['⭐', '🌟', '💡', '🚀', '✅', '❌', '💬', '📌', '🎯', '🔥', '❤️', '👍', '🎉', '👀', '🧠', '⚡'];

function closeReactions() {
  const button = document.getElementById('reactionsBtn');
  if (button && isPopoverOpen(button)) closePopover();
  button?.classList.remove('is-active');
  deactivatePanel('reactions');
}

export function openReactions(anchor) {
  const button = anchor || document.getElementById('reactionsBtn');
  if (button && isPopoverOpen(button)) {
    closePopover();
    return;
  }
  activatePanel('reactions');
  button?.classList.add('is-active');
  const html = `
    <div class="popover-title">React</div>
    <div class="emoji-grid reaction-row">
      ${REACTIONS.map((emoji) => `<button class="emoji-btn" data-reaction="${emoji}" aria-label="React ${emoji}">${emoji}</button>`).join('')}
    </div>
    <div class="popover-title">Stickers</div>
    <div class="emoji-grid">
      ${STICKERS.map((emoji) => `<button class="emoji-btn" data-sticker="${emoji}" aria-label="Add ${emoji} sticker">${emoji}</button>`).join('')}
    </div>`;
  const el = openPopover({
    anchor,
    html,
    side: 'top',
    align: 'end',
    onClose: () => {
      button?.classList.remove('is-active');
      deactivatePanel('reactions');
    },
  });
  el.querySelectorAll('[data-reaction]').forEach((button) => {
    button.addEventListener('click', () => spawnReaction(button.dataset.reaction));
  });
  el.querySelectorAll('[data-sticker]').forEach((button) => {
    button.addEventListener('click', () => {
      insertSticker(button.dataset.sticker);
      closePopover();
    });
  });
}

function spawnReaction(emoji) {
  const node = document.createElement('div');
  node.className = 'reaction-float';
  node.textContent = emoji;
  node.style.left = `${20 + Math.random() * 60}vw`;
  node.style.bottom = '90px';
  document.getElementById('app').appendChild(node);
  setTimeout(() => node.remove(), 2600);
}

let stickerCount = 0;

function insertSticker(emoji) {
  const vp = getViewportSize();
  const center = screenToWorld(vp.w / 2, vp.h / 2);
  const offset = (stickerCount % 5) * 24;
  stickerCount += 1;
  const sticker = createSticker(emoji, center.x + offset, center.y + offset);
  addObject(sticker);
  setSelection([sticker.id]);
  commit();
}

/* -------------------------------------------------------------------------- */
/* Embeds                                                                     */
/* -------------------------------------------------------------------------- */

export function openEmbedDialog() {
  let preview = '';
  openModal({
    title: 'Add embed',
    subtitle: 'Embeds open in a new tab. Optionally attach a local cached preview image for offline use.',
    body: `
      <label class="embed-field"><span>URL</span>
        <input class="search-field" data-embed-url type="url" placeholder="https://…">
      </label>
      <label class="embed-field"><span>Title</span>
        <input class="search-field" data-embed-title type="text" placeholder="Reference link" maxlength="120">
      </label>
      <label class="embed-field"><span>Preview image (optional)</span>
        <input class="search-field" data-embed-preview type="file" accept="image/*">
      </label>
      <div data-embed-preview-wrap hidden style="margin-bottom:12px">
        <img data-embed-preview-img alt="Embed preview" style="max-width:100%;max-height:160px;border-radius:8px;border:1px solid var(--line)">
      </div>`,
    footer: `<button class="btn btn-secondary" data-cancel>Cancel</button><button class="btn btn-primary" data-add>Add embed</button>`,
    onMount: (root) => {
      const url = root.querySelector('[data-embed-url]');
      const title = root.querySelector('[data-embed-title]');
      const previewInput = root.querySelector('[data-embed-preview]');
      const previewWrap = root.querySelector('[data-embed-preview-wrap]');
      const previewImg = root.querySelector('[data-embed-preview-img]');
      previewInput?.addEventListener('change', async () => {
        const file = previewInput.files?.[0];
        if (!file) return;
        try {
          preview = await readPreviewFile(file);
          if (previewImg) previewImg.src = preview;
          if (previewWrap) previewWrap.hidden = false;
        } catch {
          toast('Could not read that preview image', { type: 'error' });
        }
      });
      const add = () => {
        const value = url.value.trim();
        if (!/^https?:\/\//i.test(value)) {
          toast('Enter a valid http(s) URL', { type: 'error' });
          return;
        }
        const vp = getViewportSize();
        const center = screenToWorld(vp.w / 2, vp.h / 2);
        const embed = createEmbed({
          x: center.x - 210,
          y: center.y - 120,
          url: value,
          title: title.value.trim() || 'Embed',
          preview,
        });
        addObject(embed);
        setSelection([embed.id]);
        closeModal();
        commit();
      };
      root.querySelector('[data-add]')?.addEventListener('click', add);
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      url?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') add();
      });
      requestAnimationFrame(() => url?.focus());
    },
  });
}

async function readPreviewFile(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  const max = 640;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (typeof bitmap.close === 'function') bitmap.close();
  let src = canvas.toDataURL('image/webp', 0.82);
  if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/jpeg', 0.85);
  return src;
}

export function openEmbed(embed) {
  if (!embed?.url) return;
  window.open(embed.url, '_blank', 'noopener,noreferrer');
}

/* -------------------------------------------------------------------------- */
/* Init                                                                       */
/* -------------------------------------------------------------------------- */

export function initExtras() {
  registerPanel('timer', closeTimer);
  registerPanel('reactions', closeReactions);
  document.getElementById('timerBtn')?.addEventListener('click', toggleTimer);
  const reactionsBtn = document.getElementById('reactionsBtn');
  reactionsBtn?.addEventListener('click', () => openReactions(reactionsBtn));
}

export { timeAgo };
