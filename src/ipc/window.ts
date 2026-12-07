import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const isDesktop = isTauri();

export async function operateWindow(action: 'minimize' | 'maximize' | 'close') {
  const window = getCurrentWindow();
  switch (action) {
    case 'minimize': await window.minimize(); break;
    case 'maximize': await window.toggleMaximize(); break;
    case 'close': await window.close(); break;
  }
}
