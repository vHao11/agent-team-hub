import { useApi } from '../hooks';
import type { CapabilityList, WorkflowStepDefinition } from '../types';
import { dependencySummary } from './workflowHelpers';

export function WorkflowPreview({ steps, title = '流程预览' }: { steps: WorkflowStepDefinition[]; title?: string }) {
  const catalog = useApi<CapabilityList>(steps.some(step => step.capabilities?.length) ? '/capabilities' : null);
  return <section className="flow-preview-panel" aria-label={title}>
    <div className="flow-preview-heading"><h3>{title}</h3><span>{steps.length} 个步骤</span></div>
    <div className="flow-preview-list">{steps.map((step, index) => <div className="flow-preview-item" key={step.key}>
      <span className="flow-number">{index + 1}</span><div><strong>{step.name || '未命名步骤'}</strong><small>{dependencySummary(steps, index)}</small>
        <details className="flow-requirements"><summary>交付要求</summary>{step.description && <p>{step.description}</p>}<p>必需材料：{step.required_artifact_kinds.join('、')}</p><p>验收标准：{step.acceptance_spec.join('；')}</p><p>步骤工具：{step.capabilities == null ? '跟随承接团队工具集' : step.capabilities.length ? step.capabilities.map(pin => `${catalog.data?.items.find(capability => capability.id === pin.capability_id)?.name || pin.capability_id} v${pin.version}`).join('、') : '不使用工具'}</p></details>
      </div>
    </div>)}</div>
  </section>;
}
