import type { WorkflowDefinition, WorkflowStepDefinition } from '../types';

/** Older templates omit depends_on to mean the preceding step. Resolve that before editing. */
export function dependenciesFor(steps: WorkflowStepDefinition[], index: number): string[] {
  return steps[index].depends_on ?? (index > 0 ? [steps[index - 1].key] : []);
}

export function explicitDependencies(definition: WorkflowDefinition): WorkflowDefinition {
  const copy = structuredClone(definition);
  return { ...copy, steps: copy.steps.map((step, index) => ({ ...step, depends_on: dependenciesFor(copy.steps, index) })) };
}

export function dependencySummary(steps: WorkflowStepDefinition[], index: number): string {
  const parents = dependenciesFor(steps, index);
  if (!parents.length) return '无前置步骤，可直接开始';
  const names = parents.map(key => steps.find(step => step.key === key)?.name || '未命名步骤');
  return `等待 ${names.join('、')} 验收通过`;
}

export function createsDependencyCycle(steps: WorkflowStepDefinition[], stepKey: string, candidateKey: string): boolean {
  const seen = new Set<string>();
  function reachesStep(key: string): boolean {
    if (key === stepKey) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    const index = steps.findIndex(step => step.key === key);
    return index !== -1 && dependenciesFor(steps, index).some(reachesStep);
  }
  return reachesStep(candidateKey);
}
