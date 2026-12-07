import { useRef, useState } from 'react';
import { useApi } from '../hooks';
import type { CapabilityList, CapabilityWithVersions, ToolsetItem } from '../types';
import { ErrorBanner, Field } from './ui';

export function StepCapabilities({ value, onChange }: { value: ToolsetItem[] | null | undefined; onChange: (value: ToolsetItem[] | null) => void }) {
  const pinned = value != null;
  const previousPins = useRef<ToolsetItem[]>(value || []);
  const [chosen, setChosen] = useState('');
  const [version, setVersion] = useState('');
  const catalog = useApi<CapabilityList>(pinned ? '/capabilities' : null);
  const detailPath = pinned && chosen ? `/capabilities/${encodeURIComponent(chosen)}?view=summary` : null;
  const detail = useApi<CapabilityWithVersions>(detailPath);
  const releases = detail.settledPath === detailPath ? detail.data?.releases || [] : [];
  const pins = value || [];

  function changeMode(next: 'team' | 'fixed') {
    if (next === 'team') {
      previousPins.current = pins;
      onChange(null);
    } else onChange(previousPins.current);
    setChosen('');
    setVersion('');
  }
  function addPin() {
    if (!chosen || !version || !releases.some(release => release.version === version)) return;
    onChange([...pins.filter(pin => pin.capability_id !== chosen), { capability_id: chosen, version }]);
    setChosen('');
    setVersion('');
  }

  return <fieldset className="builder-capabilities">
    <legend>步骤使用的工具</legend>
    <p className="field-hint">步骤激活后锁定所用版本；实际加载方式取决于执行器和宿主。</p>
    <div className="capability-modes">
      <label><input type="radio" name="capability-mode" checked={!pinned} onChange={() => changeMode('team')} />跟随承接团队工具集</label>
      <label><input type="radio" name="capability-mode" checked={pinned} onChange={() => changeMode('fixed')} />指定固定版本</label>
    </div>
    {pinned && <div className="capability-picker">
      <p className="field-hint">没有添加工具时，此步骤不会使用团队工具集。</p>
      <ErrorBanner error={catalog.error} onRetry={catalog.refresh} />
      <div className="form-grid">
        <Field label="选择工具"><select aria-label="选择工具" value={chosen} disabled={catalog.loading || !!catalog.error} onChange={event => { setChosen(event.target.value); setVersion(''); }}>
          <option value="">{catalog.loading ? '正在读取工具…' : '选择已发布的工具'}</option>
          {(catalog.data?.items || []).filter(capability => capability.latest_version).map(capability => <option value={capability.id} key={capability.id}>{capability.name}</option>)}
        </select></Field>
        <Field label="选择工具版本"><select aria-label="选择工具版本" value={version} disabled={!chosen || detail.loading || detail.settledPath !== detailPath || !!detail.error} onChange={event => setVersion(event.target.value)}>
          <option value="">{detail.loading && chosen ? '正在读取版本…' : '选择版本'}</option>
          {releases.map(release => <option value={release.version} key={release.id}>{release.version}</option>)}
        </select></Field>
      </div>
      <ErrorBanner error={detail.error} onRetry={detail.refresh} />
      <button type="button" className="button button-small" onClick={addPin} disabled={!chosen || !version || (pins.length >= 100 && !pins.some(pin => pin.capability_id === chosen))}>添加或更新工具</button>
      {pins.length > 0 ? <ul className="capability-pins">{pins.map(pin => <li key={pin.capability_id}>
        <span>{catalog.data?.items.find(capability => capability.id === pin.capability_id)?.name || pin.capability_id} <strong>v{pin.version}</strong></span>
        <button type="button" className="text-button danger-text" aria-label={`移除工具 ${catalog.data?.items.find(capability => capability.id === pin.capability_id)?.name || pin.capability_id}`} onClick={() => onChange(pins.filter(item => item.capability_id !== pin.capability_id))}>移除</button>
      </li>)}</ul> : <p className="capability-pins-empty">当前未指定工具。</p>}
    </div>}
  </fieldset>;
}
