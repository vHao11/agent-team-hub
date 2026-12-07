import { HubClient } from '@agent-team-hub/client';
import type { components, paths, WorkItemCommands } from '@agent-team-hub/client';
import type { InputSnapshot } from '@agent-team-hub/client/contracts';

type ItemResponse = paths['/api/v1/work-items/{identifier}']['get']['responses'][200]['content']['application/json'];

export async function checkClientTypes(hub: HubClient, adapterSnapshot: InputSnapshot) {
  const detail: ItemResponse = await hub.getItem('item');
  const run: components['schemas']['Run'] = await hub.getRun('run');
  const upstreamRevision: number | undefined = run.input_snapshot.upstream_deliveries?.[0]?.spec_revision;
  const generation: number | null | undefined = detail.runs[0]?.input_snapshot.pipeline_generation;
  const adapterDelivery: string | undefined = adapterSnapshot.upstream_deliveries?.[0]?.delivery_id;

  const fullPipelines = await hub.listPipelines();
  const fullDefinition: components['schemas']['PublishedWorkflow'] = fullPipelines.items[0].template_version.definition;
  const page = await hub.listPipelines({ view: 'summary', limit: 20, offset: 0 });
  // @ts-expect-error Pipeline cards omit step attempts.
  page.items[0].steps[0].attempts;

  const capability = await hub.getCapability('capability');
  const files: Record<string, string> = capability.releases[0].files;
  const summary = await hub.getCapability('capability', { view: 'summary' });
  // @ts-expect-error Summary releases omit file contents.
  summary.releases[0].files;

  const command: Omit<WorkItemCommands['reassign'], 'operation_id'> = {
    expected_version: 2, target_team_id: 'team',
  };
  await hub.command('item', 'reassign', command);
  // @ts-expect-error Reassignment requires a target team.
  await hub.command('item', 'reassign', { expected_version: 2 });
  return { upstreamRevision, generation, adapterDelivery, fullDefinition, page, files };
}
