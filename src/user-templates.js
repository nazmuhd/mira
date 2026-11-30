/* User-defined templates stored locally as board payload snapshots. */

import { boardPayload } from './persist.js';
import { mergeBoardData } from './io.js';
import { toast } from './ui/toast.js';

const KEY = 'miro-clone-user-templates-v1';

function readAll() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeAll(items) {
  localStorage.setItem(KEY, JSON.stringify(items.slice(0, 40)));
}

export function listUserTemplates() {
  return readAll().sort((a, b) => b.createdAt - a.createdAt);
}

export function saveCurrentAsTemplate(name) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) {
    toast('Enter a template name', { type: 'error' });
    return false;
  }
  const items = readAll();
  items.unshift({
    id: `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: clean,
    createdAt: Date.now(),
    payload: boardPayload(),
  });
  writeAll(items);
  toast('Template saved', { type: 'success' });
  return true;
}

export function deleteUserTemplate(id) {
  writeAll(readAll().filter((item) => item.id !== id));
  toast('Template deleted');
}

export function insertUserTemplate(id) {
  const template = readAll().find((item) => item.id === id);
  if (!template) return false;
  try {
    mergeBoardData(template.payload);
    toast(`${template.name} template added`, { type: 'success' });
    return true;
  } catch (error) {
    console.warn('[templates] could not insert user template', error);
    toast('Could not insert that template', { type: 'error' });
    return false;
  }
}
