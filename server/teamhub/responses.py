"""Wire models for the public HTTP API, independent of command validation."""
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from .schemas import Kind, RunStatus

ItemStatus = Literal['open', 'accepted', 'active', 'review', 'done', 'cancelled']
Priority = Literal['normal', 'high', 'urgent']
PipelineStatus = Literal['draft', 'active', 'paused', 'completed', 'cancelled']
StepState = Literal['waiting', 'awaiting_accept', 'declined', 'accepted', 'working',
                    'awaiting_review', 'completed', 'cancelled']


class StoredPayload(BaseModel):
    # Preserve additional fields in historical snapshots and attachment links.
    model_config = ConfigDict(extra='allow')


class ErrorInfo(BaseModel):
    code: str
    message: str
    details: Any = None


class ErrorResponse(BaseModel):
    error: ErrorInfo


class Health(BaseModel):
    status: Literal['ok']
    version: str
    demo_mode: bool


class TeamInfo(BaseModel):
    id: str
    name: str


class UserInfo(BaseModel):
    id: str
    name: str
    team_id: str
    role: str


class ProjectInfo(BaseModel):
    id: str
    name: str
    description: str | None
    scope: Literal['flexible', 'internal'] = 'flexible'


class CreatedUser(BaseModel):
    user: UserInfo
    token: str


class DemoIdentity(BaseModel):
    id: str
    name: str
    team_id: str
    token: str


class DemoIdentities(BaseModel):
    identities: list[DemoIdentity]


class Bootstrap(BaseModel):
    me: UserInfo
    teams: list[TeamInfo]
    users: list[UserInfo]
    projects: list[ProjectInfo]
    demo_mode: bool


class LocalAdapterProtocol(BaseModel):
    name: str
    version: int
    transport: str
    kinds: list[str]
    board_methods: list[str]
    executor_methods: list[str]


class IntegrationSemantics(BaseModel):
    business_completion_requires_review: bool
    external_execution_requires_explicit_start: bool
    cancellation_requires_confirmation: bool
    unknown_execution_blocks_duplicate_start: bool
    board_sync_direction: str
    workflow_dependencies: str
    rollback_invalidates_descendants: bool
    automatic_dispatch_requires_per_pipeline_opt_in: bool


class IntegrationContract(BaseModel):
    contract: str
    version: int
    http_api: str
    business_transports: list[str]
    local_adapter_protocol: LocalAdapterProtocol
    run_statuses: list[RunStatus]
    semantics: IntegrationSemantics


class ArtifactReference(StoredPayload):
    label: str
    url: str
    kind: str | None = None
    id: str | None = None
    size: int | None = None
    content_type: str | None = None


class UploadedArtifact(BaseModel):
    id: str
    label: str
    url: str
    size: int
    content_type: str
    sha256: str


class WorkItem(BaseModel):
    id: str
    number: str
    title: str
    description: str
    project_id: str
    requesting_team_id: str
    requester_id: str
    owner_team_id: str
    pending_target_team_id: str | None
    assignee_id: str | None
    reviewer_id: str
    requested_assignee_id: str | None = None
    status: ItemStatus
    priority: Priority
    due_at: str | None
    acceptance_spec: list[str]
    input_artifacts: list[ArtifactReference] = Field(default_factory=list)
    blocked_reason: str | None
    waiting_on: str | None
    next_action: str | None
    version: int
    spec_revision: int
    current_delivery_id: str | None
    assignment_generation: int
    created_at: str
    updated_at: str


class ListedWorkItem(WorkItem):
    pending_assignee_id: str | None = None


class ItemSummary(BaseModel):
    mine: int
    my_review: int
    new_requests: int
    transfers: int
    active: int
    review: int
    done: int
    urgent: int
    blocked: int


class ItemList(BaseModel):
    items: list[ListedWorkItem]
    total: int
    limit: int
    offset: int
    summary: ItemSummary | None = None


class ProgressRecord(BaseModel):
    id: str
    work_item_id: str
    summary: str
    blocked_reason: str | None
    waiting_on: str | None
    next_action: str | None
    author_id: str
    created_at: str


class DeliveryRecord(BaseModel):
    id: str
    work_item_id: str
    sequence: int
    spec_revision: int
    summary: str
    artifacts: list[ArtifactReference]
    run_ids: list[str]
    submitted_by: str
    pipeline_attempt_id: str | None = None
    created_at: str


class ReviewRecord(BaseModel):
    id: str
    delivery_id: str
    decision: Literal['approve', 'request_changes']
    reason: str
    reviewer_id: str
    created_at: str


class BindingRecord(BaseModel):
    id: str
    work_item_id: str
    user_id: str
    client_instance_id: str
    harness: str
    workspace_ref: str
    local_todo_id: str | None
    session_id: str | None
    created_at: str
    updated_at: str


class HubEvent(BaseModel):
    id: int
    type: str
    entity_id: str
    actor_id: str
    payload: dict[str, Any]
    created_at: str


class EventFeed(BaseModel):
    events: list[HubEvent]
    next_cursor: int
    has_more: bool


class ToolsetItem(StoredPayload):
    capability_id: str
    version: str


class ResolvedRelease(ToolsetItem):
    release_id: str
    name: str


class UpstreamDelivery(StoredPayload):
    delivery_id: str
    work_item_id: str
    spec_revision: int
    summary: str
    artifacts: list[ArtifactReference]


class ReviewFeedback(StoredPayload):
    review_id: str
    delivery_id: str
    reviewer_id: str
    reason: str
    source_attempt_id: str | None = None


class RunInputSnapshot(StoredPayload):
    title: str
    description: str
    acceptance_spec: list[str]
    input_artifacts: list[ArtifactReference] = Field(default_factory=list)
    spec_revision: int
    capability_releases: list[ResolvedRelease]
    pipeline_attempt_id: str | None = None
    pipeline_generation: int | None = None
    upstream_deliveries: list[UpstreamDelivery] = Field(default_factory=list)
    review_feedback: ReviewFeedback | None = None


class Run(BaseModel):
    id: str
    dispatch_id: str
    work_item_id: str
    client_instance_id: str
    harness: str
    workspace_ref: str
    requested_by: str
    status: RunStatus
    external_session_id: str | None
    external_run_id: str | None
    capability_releases: list[ResolvedRelease]
    result_summary: str
    spec_revision: int
    assignment_generation: int
    input_snapshot: RunInputSnapshot
    sequence: int
    pipeline_attempt_id: str | None = None
    created_at: str
    last_seen_at: str


class PipelineInputSnapshot(StoredPayload):
    upstream_deliveries: list[UpstreamDelivery]
    review_feedback: ReviewFeedback | None = None


class PipelineContext(BaseModel):
    pipeline_id: str
    pipeline_status: PipelineStatus
    generation: int
    step_id: str
    step_key: str
    attempt_id: str
    ordinal: int
    current: bool
    required_artifact_kinds: list[str]
    requested_assignee_id: str | None
    capability_releases: list[ResolvedRelease] | None
    input_snapshot: PipelineInputSnapshot


class ItemDetail(BaseModel):
    item: WorkItem
    allowed_actions: list[str]
    pipeline_context: PipelineContext | None
    progress: list[ProgressRecord]
    deliveries: list[DeliveryRecord]
    reviews: list[ReviewRecord]
    runs: list[Run]
    bindings: list[BindingRecord]
    events: list[HubEvent]
    dependencies: list[WorkItem]


class WorkflowRoleInfo(StoredPayload):
    key: str
    label: str
    kind: Literal['team', 'reviewer']


class WorkflowStepDefinition(StoredPayload):
    key: str
    name: str
    description: str = ''
    team_role: str
    reviewer_role: str
    acceptance_spec: list[str]
    required_artifact_kinds: list[str]
    capabilities: list[ToolsetItem] | None = None
    depends_on: list[str] | None = None


class WorkflowDraft(StoredPayload):
    roles: list[WorkflowRoleInfo]
    steps: list[WorkflowStepDefinition]


class PublishedWorkflow(WorkflowDraft):
    name: str
    description: str


class WorkflowVersion(BaseModel):
    id: str
    template_id: str
    version: int
    definition: PublishedWorkflow
    sha256: str
    published_by: str
    created_at: str


class WorkflowTemplate(BaseModel):
    id: str
    name: str
    description: str
    owner_team_id: str
    created_by: str
    draft: WorkflowDraft | None
    draft_revision: int
    created_at: str
    updated_at: str
    versions: list[WorkflowVersion]


class WorkflowTemplateList(BaseModel):
    items: list[WorkflowTemplate]


class WorkflowValidation(BaseModel):
    valid: bool
    errors: list[str]
    draft_revision: int


class PipelineCard(BaseModel):
    id: str
    title: str
    description: str
    project_id: str
    status: PipelineStatus
    blocked_reason: str | None
    updated_at: str


class Pipeline(PipelineCard):
    template_version_id: str
    requesting_team_id: str
    created_by: str
    role_bindings: dict[str, str]
    version: int
    generation: int
    priority: Priority
    due_at: str | None
    created_at: str


class PipelineAttempt(BaseModel):
    id: str
    step_id: str
    ordinal: int
    work_item_id: str
    input_snapshot: PipelineInputSnapshot
    created_at: str
    ended_at: str | None


class PipelineStepView(BaseModel):
    id: str
    pipeline_id: str
    step_key: str
    position: int
    definition: WorkflowStepDefinition
    target_team_id: str
    reviewer_id: str
    requested_assignee_id: str | None
    capability_releases: list[ResolvedRelease] | None
    current_attempt_id: str | None
    attempt: PipelineAttempt | None
    attempts: list[PipelineAttempt]
    item: WorkItem | None
    state: StepState


class PipelineView(BaseModel):
    pipeline: Pipeline
    template_version: WorkflowVersion
    steps: list[PipelineStepView]
    allowed_actions: list[str]
    can_rollback: bool


class PipelineList(BaseModel):
    items: list[PipelineView]


class PipelineTemplateSummary(BaseModel):
    name: str
    version: int


class PipelineStepSummary(BaseModel):
    id: str
    step_key: str
    position: int
    name: str
    state: StepState


class PipelineSummary(BaseModel):
    pipeline: PipelineCard
    template_version: PipelineTemplateSummary
    steps: list[PipelineStepSummary]


class PipelinePage(BaseModel):
    items: list[PipelineSummary]
    total: int
    limit: int
    offset: int


class CapabilityInfo(BaseModel):
    id: str
    slug: str
    name: str
    description: str
    kind: Kind
    owner_team_id: str
    tags: list[str]
    latest_version: str | None
    created_at: str


class CapabilityList(BaseModel):
    items: list[CapabilityInfo]
    total: int


class ReleaseSummary(BaseModel):
    id: str
    capability_id: str
    version: str
    created_at: str


class ReleaseDetail(ReleaseSummary):
    manifest: dict[str, Any]
    files: dict[str, str]


class CapabilityDetail(CapabilityInfo):
    releases: list[ReleaseDetail]


class CapabilityWithVersions(CapabilityInfo):
    releases: list[ReleaseSummary]


class ToolsetView(BaseModel):
    team_id: str
    version: int
    items: list[ToolsetItem]
