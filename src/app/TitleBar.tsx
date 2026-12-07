import { Icon } from '../components/fluent';
import { isDesktop, operateWindow } from '../ipc/window';
import styles from './window.module.css';

const controls = [
  ['minimize', '最小化'],
  ['maximize', '最大化'],
  ['close', '关闭'],
] as const;

export function TitleBar({ breadcrumb, demo, notify }: {
  breadcrumb: string; demo: boolean; notify: (message: string) => void;
}) {
  async function handleWindow(action: (typeof controls)[number][0]) {
    if (!isDesktop) {
      notify('窗口操作可在 Windows 桌面版使用');
      return;
    }
    try {
      await operateWindow(action);
    } catch {
      notify('窗口操作失败');
    }
  }

  return <header className={`tb ${styles.titleBar}`} data-tauri-drag-region>
    <span className="logo" data-tauri-drag-region />
    <b data-tauri-drag-region>Baton</b>
    <span className="crumb" data-tauri-drag-region>{breadcrumb}</span>
    <span className="sp" data-tauri-drag-region />
    <span className="badge" data-tauri-drag-region>{demo ? '示例数据' : '本地项目'}</span>
    {controls.map(([action, label]) => <button key={action} type="button"
      className={`wc${action === 'close' ? ' x' : ''}`} aria-label={label}
      onClick={() => void handleWindow(action)}><Icon name={action} /></button>)}
  </header>;
}
