import { useEffect, useState } from 'react';
import { Avatar, Badge, Button, Icon, Modal } from '../components/fluent';
import { sampleVersions } from '../store/samples';
import { vendorNames } from '../store/team';
import { vendors } from './Navigation';
import { getConcurrency, setConcurrency, type Detection } from '../ipc/tasks';
import { isDesktop } from '../ipc/window';
import { projectFailure } from '../store/teamValidation';

export type Preview = 'settings' | 'merge';

export function PreviewDialog({ kind, close, notify, demo, detections }: {
  kind: Preview; close: () => void; notify: (message: string) => void; demo: boolean; detections: Detection[];
}) {
  const [concurrency, setLocalConcurrency] = useState('3');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (kind !== 'settings' || !isDesktop) return;
    void getConcurrency().then((number) => setLocalConcurrency(String(number))).catch((error) => notify(projectFailure(error).message));
  }, [kind, notify]);
  async function saveConcurrency() {
    const value = Number(concurrency);
    if (!Number.isInteger(value) || value < 1 || value > 16) {
      notify('并发上限须在 1 至 16 之间');
      return;
    }
    setSaving(true);
    try {
      await setConcurrency(value);
      notify('已保存全局并发上限');
    } catch (error) { notify(projectFailure(error).message); }
    finally { setSaving(false); }
  }
  if (kind === 'settings') {
    return <Modal title="CLI 连接" onClose={close}>
      {vendors.map((vendor) => {
        const result = detections.find((entry) => entry.vendor === vendor);
        const status = result ? !result.installed ? '未安装' : result.logged_in ? '已登录' : result.logged_in === false ? '未登录' : '待验证' : '检测中';
        return <div className="card row" style={{ gap: 12 }} key={vendor}>
        <Avatar vendor={vendor} />
        <div style={{ flex: 1 }}>
          <b>{vendorNames[vendor]} CLI</b>
          <p className="hint">{result ? [result.version, result.detail].filter(Boolean).join(' · ') : !demo ? '运行时使用本机登录的 CLI' : sampleVersions[vendor]
            ? `v${sampleVersions[vendor]} · 使用你自己的订阅额度`
            : '未检测到，请先安装：npm i -g @google/gemini-cli'}</p>
        </div>
        <Badge kind={result?.logged_in ? 'ok' : 'wa'}>{status}</Badge>
      </div>; })}
      <p className="hint">运行时使用本机 CLI 的登录状态。</p>
      <div className="row"><label htmlFor="concurrency">全局并发上限</label>
        <input className="in" id="concurrency" type="number" min="1" max="16" value={concurrency} style={{ width: 72 }}
          disabled={!isDesktop} onChange={(event) => setLocalConcurrency(event.target.value)} />
        <Button className="s" disabled={!isDesktop || saving} onClick={() => void saveConcurrency()}>保存设置</Button>
      </div>
    </Modal>;
  }
  return <Modal title="确认合并" onClose={close} action={<Button className="p" onClick={() => {
    close();
    notify('已确认示例合并');
  }}>确认</Button>}>
    <p className="hint">当前为示例任务。确认后仅显示交互反馈。</p>
  </Modal>;
}

export function Toast({ message }: { message: string }) {
  return <div className="toast" role="status"><Icon name="info" /><span>{message}</span></div>;
}
