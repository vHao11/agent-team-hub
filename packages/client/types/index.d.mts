import type { components, paths, WorkItemCommands } from './http-api.js';

export type { components, operations, paths, WorkItemCommands } from './http-api.js';

type Schemas = components['schemas'];
type Mutation<T> = Omit<T, 'operation_id'> & { operation_id?: string };
type ItemQuery = NonNullable<paths['/api/v1/work-items']['get']['parameters']['query']>;
type PipelineQuery = NonNullable<paths['/api/v1/pipelines']['get']['parameters']['query']>;
type CatalogQuery = NonNullable<paths['/api/v1/capabilities']['get']['parameters']['query']>;
type CapabilityQuery = NonNullable<paths['/api/v1/capabilities/{identifier}']['get']['parameters']['query']>;
type ErrorOptions = { status?: number; details?: unknown; operationId?: string };
type RequestOptions = { query?: Record<string, unknown>; signal?: AbortSignal; form?: FormData };

export class HubError extends Error {
  constructor(code: string, message: string, options?: ErrorOptions);
  code: string;
  status: number;
  details?: unknown;
  operationId?: string;
  toJSON(): { error: Schemas['ErrorInfo'] & { operation_id?: string } };
}

export function operationId(): string;
export function segment(value: unknown): string;

export class HubClient {
  constructor(options?: { url?: string | URL; token?: string; fetchImpl?: typeof fetch; timeout?: number });
  base: string;
  token?: string;
  fetch: typeof fetch;
  timeout: number;
  request<T = unknown>(method: string, path: string, data?: unknown, options?: RequestOptions): Promise<T>;
  bootstrap(): Promise<Schemas['Bootstrap']>;
  integrationContract(): Promise<Schemas['IntegrationContract']>;
  listItems(query?: ItemQuery): Promise<Schemas['ItemList']>;
  getItem(id: string): Promise<Schemas['ItemDetail']>;
  getPipeline(id: string): Promise<Schemas['PipelineView']>;
  listPipelines(query: PipelineQuery & { view: 'summary' }): Promise<Schemas['PipelinePage']>;
  listPipelines(query?: PipelineQuery & { view?: 'full' }): Promise<Schemas['PipelineList']>;
  listPipelines(query: PipelineQuery): Promise<Schemas['PipelinePage'] | Schemas['PipelineList']>;
  rollbackPipeline(id: string, step: string, data: Mutation<Schemas['PipelineRollback']>): Promise<Schemas['PipelineView']>;
  createItem(data: Mutation<Schemas['CreateItem']>): Promise<Schemas['WorkItem']>;
  command<A extends keyof WorkItemCommands>(id: string, action: A, data: Mutation<WorkItemCommands[A]>): Promise<Schemas['WorkItem']>;
  submitDelivery(id: string, data: Mutation<Schemas['Delivery']>): Promise<Schemas['DeliveryRecord']>;
  reviewDelivery(id: string, data: Mutation<Schemas['Review']>): Promise<Schemas['WorkItem']>;
  uploadArtifact(blob: Blob, name?: string): Promise<Schemas['UploadedArtifact']>;
  bindItem(id: string, data: Mutation<Schemas['Binding']>): Promise<Schemas['BindingRecord']>;
  createRun(id: string, data: Mutation<Schemas['CreateRun']>): Promise<Schemas['Run']>;
  getRun(id: string): Promise<Schemas['Run']>;
  reportRun(id: string, data: Mutation<Schemas['RunEvent']>): Promise<Schemas['Run']>;
  cancelRun(id: string, data?: Mutation<Schemas['Mutation']>): Promise<Schemas['Run']>;
  events(after?: number, limit?: number): Promise<Schemas['EventFeed']>;
  listCapabilities(query?: CatalogQuery): Promise<Schemas['CapabilityList']>;
  getCapability(id: string, query: CapabilityQuery & { view: 'summary' }): Promise<Schemas['CapabilityWithVersions']>;
  getCapability(id: string, query?: CapabilityQuery & { view?: 'full' }): Promise<Schemas['CapabilityDetail']>;
  getCapability(id: string, query: CapabilityQuery): Promise<Schemas['CapabilityWithVersions'] | Schemas['CapabilityDetail']>;
  getRelease(id: string, version: string): Promise<Schemas['ReleaseDetail']>;
  createCapability(data: Mutation<Schemas['Capability']>): Promise<Schemas['CapabilityInfo']>;
  publishRelease(id: string, data: Mutation<Schemas['Release']>): Promise<Schemas['ReleaseDetail']>;
  getToolset(id: string): Promise<Schemas['ToolsetView']>;
  setToolset(id: string, data: Mutation<Schemas['Toolset']>): Promise<Schemas['ToolsetView']>;
}
