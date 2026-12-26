import { listen } from '@tauri-apps/api/event';
import { useLayoutEffect, useState } from 'react';
import { storage } from './storage.js';

export const preference = {
  priority: 'nexus-hub-high-priority',
  doubleClick: 'nexus-hub-double-click-icons',
  mappedInPlace: 'nexus-hub-mapped-in-place',
  appearance: 'nexus-hub-appearance-v1',
  image: 'nexus-hub-panel-image',
};

export const defaults = { color: null, opacity: null, radius: 12, titles: true };

export function readAppearance(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { /* Keep the original appearance. */ }
  return {
    color: typeof value?.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color : null,
    opacity: Number.isInteger(value?.opacity) && value.opacity >= 0 && value.opacity <= 100 ? value.opacity : null,
    radius: Number.isInteger(value?.radius) && value.radius >= 0 && value.radius <= 64 ? value.radius : defaults.radius,
    titles: value?.titles !== false,
  };
}

export const imageType = /^data:image\/webp;base64,[\w+/]+=*$/;

export function useWorkbenchPreferences() {
  const [appearance, setAppearance] = useState(() => readAppearance(storage.getItem(preference.appearance)));
  const [doubleClick, setDoubleClick] = useState(() => storage.getItem(preference.doubleClick) === 'true');
  const [mappedInPlace, setMappedInPlace] = useState(() => storage.getItem(preference.mappedInPlace) === 'true');
  useLayoutEffect(() => {
    let active = true;
    const revision = new Map();
    const read = async (key) => {
      if (![preference.appearance, preference.doubleClick, preference.mappedInPlace, preference.image].includes(key)) return;
      const ticket = (revision.get(key) ?? 0) + 1;
      revision.set(key, ticket);
      const raw = await storage.read(key);
      if (!active || ticket !== revision.get(key)) return;
      if (key === preference.appearance) setAppearance(readAppearance(raw));
      if (key === preference.doubleClick) setDoubleClick(raw === 'true');
      if (key === preference.mappedInPlace) setMappedInPlace(raw === 'true');
      if (key === preference.image) {
        const html = document.documentElement;
        const image = imageType.test(raw);
        html.toggleAttribute('data-panel-image', image);
        if (image) html.style.setProperty('--panel-image', `url("${raw}")`);
        else html.style.removeProperty('--panel-image');
      }
    };
    const listener = listen('workbench-preference-changed', ({ payload }) => read(payload).catch(console.error));
    listener.then(() => Promise.all(Object.values(preference).map(read))).catch(console.error);
    return () => {
      active = false;
      listener.then((stop) => stop(), () => {});
    };
  }, []);
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    for (const [name, value] of Object.entries({ color: appearance.color, opacity: appearance.opacity === null ? null : `${appearance.opacity}%`, radius: `${appearance.radius}px` })) {
      if (value === null) style.removeProperty(`--panel-${name}`);
      else style.setProperty(`--panel-${name}`, value);
    }
  }, [appearance]);
  return { appearance, doubleClick, mappedInPlace };
}
