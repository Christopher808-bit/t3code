/* oxlint-disable t3code/no-untranslated-copy -- WildDeck specialist prompts and diagnostic labels are domain-specific English payloads. */
import {
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  ProviderInstanceId,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { newMessageId, newProjectId, newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProjects, waitForProject } from "~/state/entities";
import { readEnvironmentProviders, readPrimaryEnvironmentId } from "~/state/environments";
import { environmentSummaries } from "~/state/presentation";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { environmentThreadStateAtom, threadEnvironment } from "~/state/threads";
import {
  CANONICAL_STAGE_IDS,
  STAGE_DEPENDENCIES,
  STAGE_MODEL_MATRIX,
  WILDDECK_WORKSPACE_ROOT,
  deriveMultiTrackSidebarStatus,
  type ActiveStageRunInfo,
  type ChatEntry,
  type HostToCreatureMessage,
  type HydratedCreature,
  type LiveMeta,
  type ModelRouteSpec,
  type PipelineModelsConfig,
  type ReasoningEffort,
  type StageChatSendPayload,
  type StageDispatchContextPaths,
  type StageDispatchPayload,
  type StageId,
  type StageStopPayload,
  type StylePack,
  type UsageUpsertPayload,
} from "./contract";
import {
  getBoundStageThreadRef,
  makeSubAssetBindKey,
  useCreatureShellStore,
} from "./creatureShellStore";

export interface ProviderDescriptorLike {
  readonly driver: string;
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
}

export function resolveModelSelectionFromProviders(
  providers: ReadonlyArray<ProviderDescriptorLike>,
  route: ModelRouteSpec,
): ModelSelection {
  const matched =
    providers.find(
      (provider) =>
        provider.enabled &&
        (provider.driver === route.provider || provider.instanceId === route.provider),
    ) ??
    providers.find(
      (provider) => provider.driver === route.provider || provider.instanceId === route.provider,
    );

  const options = Object.entries(route.options)
    .filter((entry): entry is [string, string | boolean] => entry[1] !== undefined)
    .map(([id, value]) => ({ id, value }));

  return {
    instanceId: matched?.instanceId ?? ProviderInstanceId.make(route.provider),
    model: route.model,
    options,
  };
}

function resolveRouteOptionsRecord(route: ModelRouteSpec): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(route.options)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function resolveRouteEffortOrThought(route: ModelRouteSpec): string | undefined {
  const preferred =
    route.options.reasoningEffort ?? route.options.thought_level ?? route.options.effort;
  if (typeof preferred === "string" && preferred.length > 0) {
    return preferred;
  }
  for (const value of Object.values(route.options)) {
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function resolveRouteReasoningEffort(route: ModelRouteSpec): ReasoningEffort {
  const raw = route.options.reasoningEffort ?? route.options.thought_level ?? route.options.effort;
  if (typeof raw === "string" && raw.length > 0) {
    return raw;
  }
  return "high";
}

export async function fetchModelRouting(
  daemonBaseUrl: string,
): Promise<PipelineModelsConfig | null> {
  try {
    const res = await fetch(`${daemonBaseUrl}/api/model-routing`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Partial<PipelineModelsConfig> | null;
    if (!raw || typeof raw !== "object" || !raw.stages || typeof raw.stages !== "object") {
      return null;
    }
    return raw as PipelineModelsConfig;
  } catch {
    return null;
  }
}

function inferOptionKeyForProvider(provider: string): string {
  if (provider === "antigravity") return "thought_level";
  if (provider === "claudeAgent") return "effort";
  return "reasoningEffort";
}

export function resolveStageModelRoute(
  stageId: StageId,
  routingConfig?: PipelineModelsConfig | null,
  modelOverride?: string,
): ModelRouteSpec {
  const base = STAGE_MODEL_MATRIX[stageId];
  const configured = routingConfig?.stages?.[stageId];
  const configuredProvider = configured?.provider ?? base.provider;
  const trimmedOverride = modelOverride?.trim();
  const model = trimmedOverride || configured?.model || base.model;

  const catalogMatch =
    routingConfig?.modelCatalog?.find(
      (entry) => entry.model === model && entry.provider === configuredProvider,
    ) ?? routingConfig?.modelCatalog?.find((entry) => entry.model === model);

  if (trimmedOverride && trimmedOverride !== configured?.model) {
    const targetProvider = catalogMatch?.provider ?? configuredProvider;
    const optionKey = catalogMatch?.optionKey ?? inferOptionKeyForProvider(targetProvider);
    const optionValue =
      catalogMatch?.defaultOptionValue ??
      configured?.options?.[optionKey] ??
      resolveRouteEffortOrThought({ ...base, options: configured?.options ?? base.options }) ??
      "high";
    return {
      ...base,
      provider: targetProvider,
      model,
      label: catalogMatch?.label ?? model,
      options: { [optionKey]: optionValue },
    };
  }

  const options = configured?.options ? { ...configured.options } : { ...base.options };
  return {
    ...base,
    provider: configuredProvider,
    model,
    label:
      catalogMatch?.label ??
      (configuredProvider === base.provider && model === base.model ? base.label : model),
    options,
  };
}

export interface TurnTokenUsageInput {
  readonly usedTokens: number;
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningOutputTokens?: number | undefined;
  readonly updatedAt?: string | undefined;
}

export interface BuildTurnUsagePayloadInput {
  readonly creatureSlug: string;
  readonly stageId: StageId;
  readonly versionId: string | null;
  readonly subAssetKey?: string;
  readonly threadId: string;
  readonly activeRunId?: string | null;
  readonly provider: string;
  readonly model: string;
  readonly effortOrThought?: string;
  readonly tokenUsage: TurnTokenUsageInput;
  readonly ts?: string;
}

export function buildTurnUsagePayload(input: BuildTurnUsagePayloadInput): UsageUpsertPayload {
  const totalTokens = Math.max(0, Math.round(input.tokenUsage.usedTokens));
  const inputTokens = Math.max(0, Math.round(input.tokenUsage.inputTokens ?? totalTokens));
  const cachedInputTokens = Math.max(0, Math.round(input.tokenUsage.cachedInputTokens ?? 0));
  const outputTokens = Math.max(0, Math.round(input.tokenUsage.outputTokens ?? 0));
  const reasoningOutputTokens = Math.max(
    0,
    Math.round(input.tokenUsage.reasoningOutputTokens ?? 0),
  );

  return {
    id: `run:${input.threadId}:${input.activeRunId || "session"}`,
    ts: input.ts ?? input.tokenUsage.updatedAt ?? new Date().toISOString(),
    creatureSlug: input.creatureSlug,
    stageId: input.stageId,
    versionId: input.versionId,
    ...(input.subAssetKey ? { subAssetKey: input.subAssetKey } : {}),
    threadId: input.threadId,
    provider: input.provider,
    model: input.model,
    ...(input.effortOrThought ? { effortOrThought: input.effortOrThought } : {}),
    source: "t3_turn",
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
  };
}

export interface ExtractedTurnTokenUsage {
  readonly usedTokens: number;
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly reasoningOutputTokens: number | undefined;
  readonly updatedAt: string;
}

export function extractProjectionTurnTokenUsage(
  projection: OrchestrationV2ThreadProjection,
  activeRunId?: string | null,
): ExtractedTurnTokenUsage | null {
  const activeProviderThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const keptTurns = keptProviderTurns(projection);
  const matchingTurns = activeProviderThread
    ? keptTurns.filter((turn) => turn.providerThreadId === activeProviderThread.id)
    : keptTurns;

  const hasActiveRunId = typeof activeRunId === "string" && activeRunId.length > 0;
  let runScopedTurns = matchingTurns;
  if (hasActiveRunId) {
    const activeRunAttemptIds = new Set(
      projection.attempts
        .filter((attempt) => attempt.runId === activeRunId)
        .map((attempt) => attempt.id),
    );
    runScopedTurns = matchingTurns.filter(
      (turn) => turn.runAttemptId !== null && activeRunAttemptIds.has(turn.runAttemptId),
    );
    if (runScopedTurns.length === 0) {
      return null;
    }
  }

  const perTurnEntries = runScopedTurns.filter((turn) => {
    const u = turn.turnTokenUsage;
    if (!u || u.usageStatus === "unavailable") return false;
    return (u.inputTokens ?? 0) + (u.outputTokens ?? 0) > 0;
  });

  if (perTurnEntries.length > 0) {
    let sumInput = 0;
    let sumCachedInput = 0;
    let sumOutput = 0;
    let sumReasoning = 0;

    for (const turn of perTurnEntries) {
      const u = turn.turnTokenUsage!;
      sumInput += u.inputTokens ?? 0;
      sumCachedInput += u.cachedInputTokens ?? 0;
      sumOutput += u.outputTokens ?? 0;
      sumReasoning += u.reasoningTokens ?? 0;
    }

    const latestPerTurn = perTurnEntries[perTurnEntries.length - 1]!;
    return {
      usedTokens: sumInput + sumOutput,
      inputTokens: sumInput,
      cachedInputTokens: sumCachedInput,
      outputTokens: sumOutput,
      reasoningOutputTokens: sumReasoning,
      updatedAt: String(
        latestPerTurn.completedAt ?? latestPerTurn.startedAt ?? projection.updatedAt,
      ),
    };
  }

  const tokenUsage = latestProviderTurnTokenUsage(
    runScopedTurns,
    hasActiveRunId ? null : projection,
    hasActiveRunId ? undefined : activeProviderThread,
  );

  if (tokenUsage !== null) {
    const inputTokens = tokenUsage.inputTokens;
    const outputTokens = tokenUsage.outputTokens;
    const derivedTotal =
      tokenUsage.usedTokens > 0 ? tokenUsage.usedTokens : (inputTokens ?? 0) + (outputTokens ?? 0);
    if (derivedTotal <= 0) return null;
    return {
      usedTokens: derivedTotal,
      inputTokens: inputTokens ?? derivedTotal,
      cachedInputTokens: tokenUsage.cachedInputTokens,
      outputTokens,
      reasoningOutputTokens: tokenUsage.reasoningOutputTokens,
      updatedAt: tokenUsage.updatedAt,
    };
  }

  if (!hasActiveRunId) {
    const contextUsage = activeProviderThread?.contextUsage;
    if (contextUsage && contextUsage.usedTokens > 0) {
      return {
        usedTokens: contextUsage.usedTokens,
        inputTokens: contextUsage.inputTokens,
        cachedInputTokens: contextUsage.cachedInputTokens,
        outputTokens: contextUsage.outputTokens,
        reasoningOutputTokens: contextUsage.reasoningOutputTokens,
        updatedAt: String(activeProviderThread.updatedAt),
      };
    }
  }

  return null;
}

async function postUsageUpsertBestEffort(
  daemonBaseUrl: string,
  creatureSlug: string,
  payload: UsageUpsertPayload,
): Promise<void> {
  try {
    await fetch(`${daemonBaseUrl}/api/creatures/${encodeURIComponent(creatureSlug)}/usage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    // Keep turn mirroring resilient even if usage ledger endpoint is unavailable.
  }
}

function unwrapCreatureResponse(raw: unknown): HydratedCreature | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const candidate =
    record.creature && typeof record.creature === "object"
      ? (record.creature as Partial<HydratedCreature>)
      : (record as Partial<HydratedCreature>);
  if (candidate.manifest && candidate.state && candidate.stages) {
    return candidate as HydratedCreature;
  }
  return null;
}

function syncSidebarStatusFromHydratedCreature(
  creatureSlug: string,
  hydrated: HydratedCreature,
): void {
  const store = useCreatureShellStore.getState();
  if (!store.creaturesBySlug[creatureSlug]) return;
  const liveStatuses: Partial<Record<StageId, LiveMeta["status"]>> = {};
  for (const stageId of CANONICAL_STAGE_IDS) {
    liveStatuses[stageId] = hydrated.stages[stageId]?.live.meta?.status;
  }
  const derived = deriveMultiTrackSidebarStatus(hydrated.state.stages, liveStatuses);
  const focused = hydrated.state.stages[hydrated.state.currentStage];
  store.updateSidebarStatus(creatureSlug, {
    displayName: hydrated.manifest.displayName,
    currentStage: hydrated.state.currentStage,
    activeStages: derived.activeStages,
    workingCount: derived.workingCount,
    reviewCount: derived.reviewCount,
    summaryLabel: derived.summaryLabel,
    activeVersion: focused?.activeVersion ?? null,
    approvedVersion: focused?.approvedVersion ?? null,
    sidebarStatus: derived.status,
    updatedAt: focused?.updatedAt ?? hydrated.manifest.createdAt,
  });
}

async function stopDaemonStageBestEffort(
  daemonBaseUrl: string,
  creatureSlug: string,
  stageId: StageId,
  reason: string,
  message?: string,
): Promise<HydratedCreature | null> {
  try {
    const res = await fetch(
      `${daemonBaseUrl}/api/creatures/${encodeURIComponent(creatureSlug)}/stages/${encodeURIComponent(stageId)}/stop`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason,
          ...(message ? { message } : {}),
        }),
        signal: AbortSignal.timeout(3_000),
      },
    );
    if (!res.ok) return null;
    const raw = await res.json().catch(() => null);
    return unwrapCreatureResponse(raw);
  } catch {
    return null;
  }
}

async function fetchHydratedCreatureBestEffort(
  daemonBaseUrl: string,
  creatureSlug: string,
): Promise<HydratedCreature | null> {
  try {
    const res = await fetch(`${daemonBaseUrl}/api/creatures/${encodeURIComponent(creatureSlug)}`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const raw = await res.json().catch(() => null);
    return unwrapCreatureResponse(raw);
  } catch {
    return null;
  }
}

async function verifyAndUnstickDaemonStage(opts: {
  daemonBaseUrl: string;
  creatureSlug: string;
  stageId: StageId;
  isDisposed: () => boolean;
  reason: string;
  message: string;
}): Promise<void> {
  if (opts.isDisposed()) return;
  const hydrated = await fetchHydratedCreatureBestEffort(opts.daemonBaseUrl, opts.creatureSlug);
  if (!hydrated || opts.isDisposed()) return;

  let latestHydrated: HydratedCreature = hydrated;
  if (hydrated.state.stages[opts.stageId]?.status === "running") {
    const stopped = await stopDaemonStageBestEffort(
      opts.daemonBaseUrl,
      opts.creatureSlug,
      opts.stageId,
      opts.reason,
      opts.message,
    );
    if (opts.isDisposed()) return;
    if (stopped) {
      latestHydrated = stopped;
    } else {
      const refreshed = await fetchHydratedCreatureBestEffort(
        opts.daemonBaseUrl,
        opts.creatureSlug,
      );
      if (refreshed) {
        latestHydrated = refreshed;
      }
    }
  }

  if (!opts.isDisposed()) {
    syncSidebarStatusFromHydratedCreature(opts.creatureSlug, latestHydrated);
  }
}

export interface NormalizedStageDispatchPayload extends StageDispatchPayload {
  readonly targetVersion: string;
  readonly upstreamVersions: Partial<Record<StageId, string>>;
  readonly contextPaths: StageDispatchContextPaths;
}

export function normalizeStageDispatchPayload(
  creatureSlug: string,
  payload: StageDispatchPayload,
): NormalizedStageDispatchPayload {
  const targetVersion =
    typeof payload.targetVersion === "string" && payload.targetVersion.trim().length > 0
      ? payload.targetVersion.trim()
      : "v001";
  const creatureDir = `${WILDDECK_WORKSPACE_ROOT}/creatures/${creatureSlug}`;
  const rawPaths = payload.contextPaths ?? {};
  const stageDir = rawPaths.stageDir ?? `${creatureDir}/stages/${payload.stageId}`;
  const versionBaseDir = payload.subAssetKey
    ? `${stageDir}/subassets/${payload.subAssetKey}`
    : stageDir;
  const parentVersionDir =
    rawPaths.parentVersionDir !== undefined
      ? rawPaths.parentVersionDir
      : payload.parentVersion
        ? `${versionBaseDir}/versions/${payload.parentVersion}`
        : null;

  return {
    ...payload,
    targetVersion,
    upstreamVersions: payload.upstreamVersions ?? {},
    contextPaths: {
      manifestPath: rawPaths.manifestPath ?? `${creatureDir}/creature.manifest.json`,
      stylePackPath:
        rawPaths.stylePackPath ?? `${WILDDECK_WORKSPACE_ROOT}/art-style/style-pack.json`,
      stageDir,
      targetVersionDir: rawPaths.targetVersionDir ?? `${versionBaseDir}/versions/${targetVersion}`,
      liveDir: rawPaths.liveDir ?? `${stageDir}/live`,
      parentVersionDir,
      upstreamArtifactDirs: rawPaths.upstreamArtifactDirs ?? {},
    },
  };
}

type HostEventMessage = {
  [K in HostToCreatureMessage["type"]]: Omit<
    Extract<HostToCreatureMessage, { type: K }>,
    "payload"
  > & {
    payload: Omit<Extract<HostToCreatureMessage, { type: K }>["payload"], "bridgeNonce">;
  };
}[HostToCreatureMessage["type"]];

type HostListener = (msg: HostEventMessage) => void;

type RunKey = string;

function makeRunKey(creatureSlug: string, stageId: StageId, subAssetKey?: string): RunKey {
  return subAssetKey
    ? makeSubAssetBindKey(creatureSlug, stageId, subAssetKey)
    : `${creatureSlug}::${stageId}`;
}

function isRunActive(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function isRunTerminal(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

function formatRuleValue(value: string | Record<string, unknown> | undefined): string {
  if (typeof value === "string" && value.trim().length > 0) return value;
  if (value && typeof value === "object") return JSON.stringify(value);
  return "unspecified";
}

function formatToolItemContent(
  item: OrchestrationV2TurnItem,
): { toolName: string; content: string } | null {
  switch (item.type) {
    case "command_execution": {
      const output = item.output ? `\n${item.output.slice(0, 1200)}` : "";
      const exitSuffix = item.exitCode !== undefined ? ` (exit ${item.exitCode})` : "";
      return {
        toolName: "command",
        content: `[command${exitSuffix}] ${item.input}${output}`.trim(),
      };
    }
    case "file_change":
      return {
        toolName: "file_change",
        content: `[file_change] ${item.fileName}`,
      };
    case "dynamic_tool": {
      const name = item.toolName ?? "tool";
      const summary =
        typeof item.output === "string"
          ? item.output.slice(0, 800)
          : item.output !== undefined
            ? JSON.stringify(item.output).slice(0, 800)
            : "";
      return {
        toolName: name,
        content: `[${name}] ${summary}`.trim(),
      };
    }
    case "file_search":
      return {
        toolName: "file_search",
        content: `[file_search] ${item.pattern ?? ""}`.trim(),
      };
    case "web_search":
      return {
        toolName: "web_search",
        content: `[web_search] ${(item.patterns ?? []).join(", ")}`.trim(),
      };
    default:
      return null;
  }
}

class StageDispatcher {
  private readonly listenersBySlug = new Map<string, Set<HostListener>>();
  private readonly activeRuns = new Map<RunKey, ActiveStageRunInfo & { creatureSlug: string }>();
  private readonly mirrorCleanups = new Map<string, () => void>();
  private readonly suppressedBridgeMessageIds = new Set<string>();
  private readonly boundEnvironmentsByThreadId = new Map<string, EnvironmentId>();

  public subscribeCreatureEvents(creatureSlug: string, listener: HostListener): () => void {
    let set = this.listenersBySlug.get(creatureSlug);
    if (!set) {
      set = new Set();
      this.listenersBySlug.set(creatureSlug, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) {
        this.listenersBySlug.delete(creatureSlug);
      }
    };
  }

  public getActiveRuns(creatureSlug: string): ActiveStageRunInfo[] {
    const results: ActiveStageRunInfo[] = [];
    for (const run of this.activeRuns.values()) {
      if (run.creatureSlug === creatureSlug) {
        const { creatureSlug: _slug, ...info } = run;
        results.push(info);
      }
    }
    return results;
  }

  public resolveModelRoute(
    stageId: StageId,
    override?: string,
    routingConfig?: PipelineModelsConfig | null,
  ): ModelRouteSpec {
    return resolveStageModelRoute(stageId, routingConfig, override);
  }

  private emitToPane(creatureSlug: string, msg: HostEventMessage): void {
    for (const listener of this.listenersBySlug.get(creatureSlug) ?? []) {
      listener(msg);
    }
  }

  private resolveSafeTargetEnvironmentId(): EnvironmentId | null {
    try {
      const primary = readPrimaryEnvironmentId();
      const connected = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
      const chosen =
        (primary && connected.includes(primary) ? primary : null) ?? connected[0] ?? primary;
      if (!chosen) return null;
      return readEnvironmentScope(chosen, AuthOrchestrationOperateScope) ? chosen : null;
    } catch {
      return null;
    }
  }

  private resolveTargetEnvironmentId(): EnvironmentId {
    const primary = readPrimaryEnvironmentId();
    const connected = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
    const chosen =
      (primary && connected.includes(primary) ? primary : null) ?? connected[0] ?? primary;
    if (!chosen) {
      throw new Error("No connected T3 environment available to launch specialist threads.");
    }
    if (!readEnvironmentScope(chosen, AuthOrchestrationOperateScope)) {
      throw new Error("Current T3 connection lacks orchestration operate permission.");
    }
    return chosen;
  }

  private async resolveWildDeckProjectId(environmentId: EnvironmentId): Promise<ProjectId> {
    const envProjects = readProjects().filter((project) => project.environmentId === environmentId);
    const matched = findProjectByPath(envProjects, WILDDECK_WORKSPACE_ROOT);
    if (matched) return matched.id;

    const projectId = newProjectId();
    const createResult = await runAtomCommand(appAtomRegistry, projectEnvironment.create, {
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(WILDDECK_WORKSPACE_ROOT),
        workspaceRoot: WILDDECK_WORKSPACE_ROOT,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (createResult._tag === "Success") {
      await waitForProject({ environmentId, projectId }, 3_000).catch(() => undefined);
      return projectId;
    }

    if (envProjects[0]) {
      return envProjects[0].id;
    }

    const error = squashAtomCommandFailure(createResult);
    throw error instanceof Error
      ? error
      : new Error("No project available in T3 environment for WildDeck specialist thread.");
  }

  private resolveModelSelection(
    environmentId: EnvironmentId,
    route: ModelRouteSpec,
  ): ModelSelection {
    return resolveModelSelectionFromProviders(readEnvironmentProviders(environmentId) ?? [], route);
  }

  private async fetchStylePack(daemonBaseUrl: string): Promise<StylePack | null> {
    try {
      const res = await fetch(`${daemonBaseUrl}/api/style-pack`);
      if (!res.ok) return null;
      return (await res.json()) as StylePack;
    } catch {
      return null;
    }
  }

  public async dispatchStage(
    creatureSlug: string,
    rawPayload: StageDispatchPayload,
    daemonBaseUrl: string,
  ): Promise<{ threadId: ThreadId; environmentId: EnvironmentId }> {
    const payload = normalizeStageDispatchPayload(creatureSlug, rawPayload);
    const runKey = makeRunKey(creatureSlug, payload.stageId, payload.subAssetKey);
    let threadId: ThreadId | null = null;

    try {
      const [stylePack, routingConfig] = await Promise.all([
        this.fetchStylePack(daemonBaseUrl),
        fetchModelRouting(daemonBaseUrl),
      ]);
      const route = resolveStageModelRoute(payload.stageId, routingConfig, payload.modelOverride);
      const routeEffort = resolveRouteReasoningEffort(route);
      const routeOptions = resolveRouteOptionsRecord(route);
      const effortOrThought = resolveRouteEffortOrThought(route);

      const environmentId = this.resolveTargetEnvironmentId();
      const projectId = await this.resolveWildDeckProjectId(environmentId);
      const modelSelection = this.resolveModelSelection(environmentId, route);

      threadId = newThreadId();
      const messageId = newMessageId();
      const createdAt = new Date().toISOString();
      const title = `${creatureSlug} · ${payload.stageId}${
        payload.subAssetKey ? `/${payload.subAssetKey}` : ""
      } (${payload.targetVersion})`;
      const prompt = buildSmallContextStagePrompt(creatureSlug, payload, route, stylePack);

      this.suppressedBridgeMessageIds.add(messageId);
      this.boundEnvironmentsByThreadId.set(threadId, environmentId);

      this.activeRuns.set(runKey, {
        creatureSlug,
        stageId: payload.stageId,
        ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
        targetVersion: payload.targetVersion,
        threadId,
        provider: route.provider,
        model: route.model,
        reasoningEffort: routeEffort,
        options: routeOptions,
        startedAt: createdAt,
      });

      useCreatureShellStore.getState().bindStageThread(creatureSlug, {
        environmentId,
        threadId,
        stageId: payload.stageId,
        ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
        targetVersion: payload.targetVersion,
        provider: route.provider,
        model: route.model,
        reasoningEffort: routeEffort,
        options: routeOptions,
        boundAt: createdAt,
      });

      this.attachThreadMirror({
        creatureSlug,
        stageId: payload.stageId,
        environmentId,
        threadId,
        daemonBaseUrl,
        runKey,
        provider: route.provider,
        model: route.model,
        versionId: payload.targetVersion,
        ...(effortOrThought ? { effortOrThought } : {}),
        ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
      });

      this.emitToPane(creatureSlug, {
        source: "t3-shell",
        type: "stage.threadBound",
        creatureSlug,
        payload: {
          stageId: payload.stageId,
          ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
          targetVersion: payload.targetVersion,
          threadId,
          provider: route.provider,
          model: route.model,
          reasoningEffort: routeEffort,
          boundAt: createdAt,
        },
      });

      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
        environmentId,
        input: {
          threadId,
          message: {
            messageId,
            role: "user",
            text: prompt,
            attachments: [],
          },
          modelSelection,
          titleSeed: title,
          runtimeMode: "full-access",
          interactionMode: "default",
          bootstrap: {
            createThread: {
              projectId,
              title,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
          createdAt,
        },
      });

      if (result._tag === "Failure") {
        const failure = squashAtomCommandFailure(result);
        throw failure instanceof Error
          ? failure
          : new Error("Failed to dispatch specialist thread");
      }

      return { threadId, environmentId };
    } catch (error) {
      this.activeRuns.delete(runKey);
      if (threadId) {
        this.mirrorCleanups.get(threadId)?.();
        this.mirrorCleanups.delete(threadId);
      }
      const errorMessage =
        error instanceof Error ? error.message : "Failed to dispatch specialist thread";
      this.emitToPane(creatureSlug, {
        source: "t3-shell",
        type: "stage.chat.event",
        creatureSlug,
        payload: {
          stageId: payload.stageId,
          ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
          threadId: threadId ?? "",
          eventKind: "error",
          errorMessage,
        },
      });
      const stopped = await stopDaemonStageBestEffort(
        daemonBaseUrl,
        creatureSlug,
        payload.stageId,
        "dispatch_error",
        errorMessage,
      );
      if (stopped) {
        syncSidebarStatusFromHydratedCreature(creatureSlug, stopped);
      }
      throw error instanceof Error ? error : new Error(errorMessage);
    }
  }

  public async stopStage(
    creatureSlug: string,
    payload: Pick<StageStopPayload, "stageId" | "subAssetKey" | "threadId" | "reason">,
    daemonBaseUrl: string,
  ): Promise<void> {
    const runKey = makeRunKey(creatureSlug, payload.stageId, payload.subAssetKey);
    const activeRun = this.activeRuns.get(runKey);
    const bound = getBoundStageThreadRef(creatureSlug, payload.stageId, payload.subAssetKey);
    const targetThreadId =
      (activeRun?.threadId as ThreadId | undefined) ??
      bound?.threadId ??
      (typeof payload.threadId === "string" && payload.threadId.length > 0
        ? (payload.threadId as ThreadId)
        : undefined);

    const environmentId =
      (targetThreadId ? this.boundEnvironmentsByThreadId.get(targetThreadId) : undefined) ??
      bound?.environmentId ??
      this.resolveSafeTargetEnvironmentId();

    if (targetThreadId) {
      this.mirrorCleanups.get(targetThreadId)?.();
      this.mirrorCleanups.delete(targetThreadId);
    }
    this.activeRuns.delete(runKey);

    if (targetThreadId && environmentId) {
      try {
        await runAtomCommand(appAtomRegistry, threadEnvironment.interruptTurn, {
          environmentId,
          input: { threadId: targetThreadId },
        });
      } catch {
        // Ignore if thread is already idle, closed, or unavailable.
      }
    }

    const stopped = await stopDaemonStageBestEffort(
      daemonBaseUrl,
      creatureSlug,
      payload.stageId,
      payload.reason ?? "user_stop",
      "Stopped by user",
    );

    if (stopped !== null) {
      this.emitToPane(creatureSlug, {
        source: "t3-shell",
        type: "stage.chat.event",
        creatureSlug,
        payload: {
          stageId: payload.stageId,
          ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
          threadId: targetThreadId ?? "",
          eventKind: "status",
          status: "stopped",
        },
      });
      syncSidebarStatusFromHydratedCreature(creatureSlug, stopped);
    } else {
      this.emitToPane(creatureSlug, {
        source: "t3-shell",
        type: "stage.chat.event",
        creatureSlug,
        payload: {
          stageId: payload.stageId,
          ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
          threadId: targetThreadId ?? "",
          eventKind: "status",
          status: "stopped",
          statusText: "Stopped by user",
        },
      });
      const refreshed = await fetchHydratedCreatureBestEffort(daemonBaseUrl, creatureSlug);
      if (refreshed) {
        syncSidebarStatusFromHydratedCreature(creatureSlug, refreshed);
      }
    }
  }

  public async forwardUserChatMessage(
    creatureSlug: string,
    payload: StageChatSendPayload,
    daemonBaseUrl: string,
  ): Promise<void> {
    const runKey = makeRunKey(creatureSlug, payload.stageId, payload.subAssetKey);
    const activeRun = this.activeRuns.get(runKey);
    const bound = getBoundStageThreadRef(creatureSlug, payload.stageId, payload.subAssetKey);
    const targetThreadId =
      (payload.threadId as ThreadId | null) ??
      (activeRun?.threadId as ThreadId | undefined) ??
      bound?.threadId ??
      null;

    if (!targetThreadId) {
      throw new Error(`No specialist thread bound for ${creatureSlug}/${payload.stageId}`);
    }

    const environmentId =
      bound?.environmentId ??
      this.boundEnvironmentsByThreadId.get(targetThreadId) ??
      this.resolveTargetEnvironmentId();
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      throw new Error("Current T3 connection lacks orchestration operate permission.");
    }

    const routingConfig = await fetchModelRouting(daemonBaseUrl);
    const configuredRoute = resolveStageModelRoute(payload.stageId, routingConfig);
    const boundProvider = activeRun?.provider ?? bound?.provider;
    const boundModel = activeRun?.model ?? bound?.model;
    const boundOptions = activeRun?.options ?? bound?.options;
    const route: ModelRouteSpec =
      boundProvider && boundModel
        ? {
            ...configuredRoute,
            provider: boundProvider,
            model: boundModel,
            options: boundOptions ? { ...boundOptions } : configuredRoute.options,
          }
        : configuredRoute;
    const effortOrThought = resolveRouteEffortOrThought(route);

    if (!this.mirrorCleanups.has(targetThreadId)) {
      this.attachThreadMirror({
        creatureSlug,
        stageId: payload.stageId,
        environmentId,
        threadId: targetThreadId,
        daemonBaseUrl,
        runKey,
        provider: route.provider,
        model: route.model,
        versionId: bound?.targetVersion ?? activeRun?.targetVersion ?? null,
        ...(effortOrThought ? { effortOrThought } : {}),
        ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
      });
    }

    const messageId = newMessageId();
    this.suppressedBridgeMessageIds.add(messageId);

    const modelSelection = this.resolveModelSelection(environmentId, route);
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
      environmentId,
      input: {
        threadId: targetThreadId,
        message: {
          messageId,
          role: "user",
          text: payload.content,
          attachments: [],
        },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        dispatchMode: "auto",
      },
    });

    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      const errorMessage =
        error instanceof Error ? error.message : "Failed to steer specialist thread";
      this.emitToPane(creatureSlug, {
        source: "t3-shell",
        type: "stage.chat.event",
        creatureSlug,
        payload: {
          stageId: payload.stageId,
          ...(payload.subAssetKey ? { subAssetKey: payload.subAssetKey } : {}),
          threadId: targetThreadId,
          eventKind: "error",
          errorMessage,
        },
      });
      throw error instanceof Error ? error : new Error(errorMessage);
    }
  }

  private attachThreadMirror(opts: {
    creatureSlug: string;
    stageId: StageId;
    environmentId: EnvironmentId;
    threadId: ThreadId;
    daemonBaseUrl: string;
    runKey: RunKey;
    subAssetKey?: string;
    provider: string;
    model: string;
    effortOrThought?: string;
    versionId: string | null;
  }): void {
    this.mirrorCleanups.get(opts.threadId)?.();

    const stateAtom = environmentThreadStateAtom(opts.environmentId, opts.threadId);
    const unmount = appAtomRegistry.mount(stateAtom);
    const streamedLengths = new Map<string, number>();
    const committedItemIds = new Set<string>();
    const settledRunIds = new Set<string>();
    let disposed = false;
    let observedWorking = false;
    let settledCheckKey: string | null = null;
    let lastReportedRunId: string | null = null;
    let lastReportedAt: string | null = null;
    let lastReportedUsedTokens = -1;
    let lastFlushMs = 0;
    let pendingUsagePayload: UsageUpsertPayload | null = null;

    const commitEntry = async (entry: ChatEntry) => {
      try {
        await fetch(
          `${opts.daemonBaseUrl}/api/creatures/${encodeURIComponent(
            opts.creatureSlug,
          )}/stages/${encodeURIComponent(opts.stageId)}/chat`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: entry.id,
              role: entry.role,
              model: entry.model,
              content: entry.content,
              ...(entry.subAssetKey ? { subAssetKey: entry.subAssetKey } : {}),
              triggerStubReply: false,
            }),
          },
        );
      } catch {
        // Keep streaming bridge resilient even if daemon temporarily disconnects.
      }

      this.emitToPane(opts.creatureSlug, {
        source: "t3-shell",
        type: "stage.chat.event",
        creatureSlug: opts.creatureSlug,
        payload: {
          stageId: opts.stageId,
          ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
          threadId: opts.threadId,
          eventKind: "committed",
          entry,
        },
      });
    };

    const handleSnapshot = (
      result: AsyncResult.AsyncResult<
        { data: Option.Option<import("@t3tools/contracts").OrchestrationV2ThreadProjection> },
        unknown
      >,
    ) => {
      if (disposed || !AsyncResult.isSuccess(result)) return;
      const projection = Option.getOrNull(result.value.data);
      if (!projection) return;

      for (const { item } of projection.visibleTurnItems) {
        if (item.type === "assistant_message") {
          const prevLen = streamedLengths.get(item.id) ?? 0;
          if (item.text.length > prevLen) {
            const deltaText = item.text.slice(prevLen);
            streamedLengths.set(item.id, item.text.length);
            this.emitToPane(opts.creatureSlug, {
              source: "t3-shell",
              type: "stage.chat.event",
              creatureSlug: opts.creatureSlug,
              payload: {
                stageId: opts.stageId,
                ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
                threadId: opts.threadId,
                eventKind: "delta",
                deltaText,
                messageId: item.messageId,
              },
            });
          }
          if (!item.streaming && !committedItemIds.has(item.id) && item.text.trim().length > 0) {
            committedItemIds.add(item.id);
            void commitEntry({
              ts: new Date().toISOString(),
              id: item.messageId,
              role: "assistant",
              model: opts.model,
              content: item.text,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
            });
          }
          continue;
        }

        if (item.type === "user_message") {
          if (
            !committedItemIds.has(item.id) &&
            !this.suppressedBridgeMessageIds.has(item.messageId) &&
            item.text.trim().length > 0
          ) {
            committedItemIds.add(item.id);
            void commitEntry({
              ts: new Date().toISOString(),
              id: item.messageId,
              role: "user",
              model: opts.model,
              content: item.text,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
            });
          }
          continue;
        }

        const toolInfo = formatToolItemContent(item);
        if (toolInfo && item.completedAt !== null && !committedItemIds.has(item.id)) {
          committedItemIds.add(item.id);
          this.emitToPane(opts.creatureSlug, {
            source: "t3-shell",
            type: "stage.chat.event",
            creatureSlug: opts.creatureSlug,
            payload: {
              stageId: opts.stageId,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
              threadId: opts.threadId,
              eventKind: "tool_progress",
              toolName: toolInfo.toolName,
              statusText: toolInfo.content,
            },
          });
          void commitEntry({
            ts: new Date().toISOString(),
            id: `t3_${item.id}`,
            role: "tool",
            model: opts.model,
            content: toolInfo.content,
            ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
          });
        }
      }

      const anyRunning = projection.runs.some((run) => isRunActive(run.status));
      const anySessionWorking = projection.providerSessions.some(
        (session) =>
          session.status === "starting" ||
          session.status === "running" ||
          session.status === "waiting",
      );
      const anyWorking = anyRunning || anySessionWorking;
      if (anyWorking) {
        observedWorking = true;
        settledCheckKey = null;
      }

      const latestRun = projection.runs.at(-1);
      const latestRunTerminal = Boolean(
        latestRun && !anyRunning && isRunTerminal(latestRun.status),
      );
      if (latestRun && latestRunTerminal && !settledRunIds.has(latestRun.id)) {
        settledRunIds.add(latestRun.id);
        this.activeRuns.delete(opts.runKey);

        if (latestRun.status === "failed") {
          this.emitToPane(opts.creatureSlug, {
            source: "t3-shell",
            type: "stage.chat.event",
            creatureSlug: opts.creatureSlug,
            payload: {
              stageId: opts.stageId,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
              threadId: opts.threadId,
              eventKind: "error",
              errorMessage: "Specialist thread failed",
            },
          });
        } else if (latestRun.status === "interrupted" || latestRun.status === "cancelled") {
          this.emitToPane(opts.creatureSlug, {
            source: "t3-shell",
            type: "stage.chat.event",
            creatureSlug: opts.creatureSlug,
            payload: {
              stageId: opts.stageId,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
              threadId: opts.threadId,
              eventKind: "status",
              status: "stopped",
              statusText: "Specialist run interrupted",
            },
          });
        } else {
          this.emitToPane(opts.creatureSlug, {
            source: "t3-shell",
            type: "stage.chat.event",
            creatureSlug: opts.creatureSlug,
            payload: {
              stageId: opts.stageId,
              ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
              threadId: opts.threadId,
              eventKind: "status",
              statusText: "Stage run completed - ready for review",
            },
          });
        }
      }

      const anySessionSettled = projection.providerSessions.some(
        (session) =>
          session.status === "error" || session.status === "stopped" || session.status === "ready",
      );
      const settledAfterWorking =
        observedWorking && !anyWorking && (latestRunTerminal || anySessionSettled);
      const turnSettled = Boolean(latestRunTerminal || settledAfterWorking);

      const activeRun =
        projection.runs.find((run) => isRunActive(run.status)) ?? projection.runs.at(-1);
      const activeRunId = activeRun?.id ?? null;
      if (activeRunId !== lastReportedRunId) {
        lastReportedRunId = activeRunId;
        lastReportedAt = null;
        lastReportedUsedTokens = -1;
        lastFlushMs = 0;
        pendingUsagePayload = null;
      }

      const tokenUsage = extractProjectionTurnTokenUsage(projection, activeRunId);
      if (tokenUsage && tokenUsage.usedTokens > 0) {
        const usageChanged =
          tokenUsage.updatedAt !== lastReportedAt ||
          tokenUsage.usedTokens !== lastReportedUsedTokens;
        if (usageChanged) {
          const usagePayload = buildTurnUsagePayload({
            creatureSlug: opts.creatureSlug,
            stageId: opts.stageId,
            versionId: opts.versionId,
            ...(opts.subAssetKey ? { subAssetKey: opts.subAssetKey } : {}),
            threadId: opts.threadId,
            activeRunId,
            provider: opts.provider,
            model: opts.model,
            ...(opts.effortOrThought ? { effortOrThought: opts.effortOrThought } : {}),
            tokenUsage,
          });
          const nowMs = Date.now();
          const throttleElapsed = nowMs - lastFlushMs >= 2_000;
          if (turnSettled || throttleElapsed) {
            lastReportedAt = tokenUsage.updatedAt;
            lastReportedUsedTokens = tokenUsage.usedTokens;
            lastFlushMs = nowMs;
            pendingUsagePayload = null;
            void postUsageUpsertBestEffort(opts.daemonBaseUrl, opts.creatureSlug, usagePayload);
          } else {
            pendingUsagePayload = usagePayload;
          }
        }
      }

      const nextCheckKey = latestRunTerminal
        ? `run:${latestRun!.id}:${latestRun!.status}`
        : settledAfterWorking
          ? `session:${String(projection.updatedAt)}`
          : null;

      if (nextCheckKey && settledCheckKey !== nextCheckKey) {
        settledCheckKey = nextCheckKey;
        if (!anyWorking) {
          this.activeRuns.delete(opts.runKey);
        }
        void verifyAndUnstickDaemonStage({
          daemonBaseUrl: opts.daemonBaseUrl,
          creatureSlug: opts.creatureSlug,
          stageId: opts.stageId,
          isDisposed: () => disposed,
          reason: "turn_completed_without_commit",
          message: "Specialist turn finished before committing stage output",
        });
      }
    };

    const unsubscribe = appAtomRegistry.subscribe(stateAtom, handleSnapshot);
    handleSnapshot(appAtomRegistry.get(stateAtom));

    this.mirrorCleanups.set(opts.threadId, () => {
      disposed = true;
      if (pendingUsagePayload) {
        const flushPayload = pendingUsagePayload;
        pendingUsagePayload = null;
        void postUsageUpsertBestEffort(opts.daemonBaseUrl, opts.creatureSlug, flushPayload);
      }
      unsubscribe();
      unmount();
    });
  }
}

export const wildDeckStageDispatcher = new StageDispatcher();

function buildStylePackPromptSection(stageId: StageId, stylePack: StylePack | null): string {
  if (!stylePack) {
    return [
      "## Externalized Art Style Pack",
      "WARNING: art-style/style-pack.json could not be loaded via /api/style-pack.",
      "Do NOT invent or hardcode an aesthetic; read art-style/style-pack.json from workspace root before generating.",
    ].join("\n");
  }

  const stageRule = stylePack.stageRules?.[stageId];
  const calibrationNotice =
    stylePack.status === "draft_uncalibrated" || stylePack.status === "uncalibrated"
      ? `STATUS: ${stylePack.status} - follow structural guardrails below and flag aesthetic assumptions for user calibration.`
      : "STATUS: locked - strictly enforce all global & stage-specific art style rules.";

  const globalRules = stylePack.globalRules;
  const lines: Array<string | null> = [
    `## Externalized Art Style Pack (v${stylePack.stylePackVersion})`,
    calibrationNotice,
    globalRules ? `- Silhouette: ${globalRules.silhouettePhilosophy ?? "unspecified"}` : null,
    globalRules ? `- Proportions: ${formatRuleValue(globalRules.proportionRatios)}` : null,
    globalRules
      ? `- Palette (60/30/10): ${formatRuleValue(globalRules.paletteEnvelope603010)}`
      : null,
    globalRules ? `- Surface Finish: ${formatRuleValue(globalRules.surfaceFinish)}` : null,
    globalRules ? `- Lighting Preset: ${formatRuleValue(globalRules.lightingPreset)}` : null,
    globalRules?.forbiddenRules && globalRules.forbiddenRules.length > 0
      ? `- Forbidden: ${globalRules.forbiddenRules.join("; ")}`
      : null,
    stageRule
      ? [
          `### Stage Rules (${stageId})`,
          stageRule.summary ? `- Summary: ${stageRule.summary}` : null,
          stageRule.checklist && stageRule.checklist.length > 0
            ? `- Checklist: ${stageRule.checklist.join(" | ")}`
            : null,
          stageRule.promptDirectives && stageRule.promptDirectives.length > 0
            ? `- Directives:\n${stageRule.promptDirectives.map((d) => `  * ${d}`).join("\n")}`
            : null,
          stageRule.qaThresholds
            ? `- QA Thresholds: ${JSON.stringify(stageRule.qaThresholds)}`
            : null,
          stageRule.toolParams ? `- Tool Params: ${JSON.stringify(stageRule.toolParams)}` : null,
        ]
          .filter((entry): entry is string => entry !== null)
          .join("\n")
      : null,
  ];

  return lines.filter((line): line is string => line !== null).join("\n");
}

export function buildSmallContextStagePrompt(
  creatureSlug: string,
  rawPayload: StageDispatchPayload,
  route: ModelRouteSpec,
  stylePack: StylePack | null,
): string {
  const payload = normalizeStageDispatchPayload(creatureSlug, rawPayload);
  const is3DStage = (
    ["03_master_3d", "04_retopo_bake", "05_rig", "06_animations"] as StageId[]
  ).includes(payload.stageId);

  const routeOptionsLabel = Object.entries(route.options)
    .filter(([, value]) => value !== undefined)
    .map(([id, value]) => `${id}=${String(value)}`)
    .join(", ");

  const robloxPreflightSection =
    payload.stageId === "10a_roblox_staging" || payload.stageId === "10b_roblox_main"
      ? [
          "",
          "## MANDATORY STEP 0 PREFLIGHT",
          "First call `roblox_studio` MCP `list_roblox_studios`. If the returned `studios` list is empty `[]`, STOP IMMEDIATELY: do NOT retry or loop. Inform the user clearly: 'Roblox Studio is not running or not connected via MCP. Open WildDeck_CreatureSandbox in Roblox Studio first, then re-run this stage.' and exit immediately.",
        ].join("\n")
      : null;

  const upstreamLines = Object.entries(payload.contextPaths.upstreamArtifactDirs)
    .map(
      ([stage, dir]) =>
        `- ${stage} (version ${payload.upstreamVersions[stage as StageId] ?? "active"}): ${dir}`,
    )
    .join("\n");

  return [
    `# WildDeck Specialist Task: ${creatureSlug} / ${payload.stageId}`,
    payload.subAssetKey ? `SubAsset Key: ${payload.subAssetKey}` : null,
    `Target Immutable Version: ${payload.targetVersion}`,
    `Model Route: ${route.provider} / ${route.model}${routeOptionsLabel ? ` (${routeOptionsLabel})` : ""}`,
    `Required Tools: ${route.requiredTools.join(", ")}`,
    `DAG Upstream Dependencies: ${STAGE_DEPENDENCIES[payload.stageId].join(", ") || "none"}`,
    route.notes ? `Stage Constraints: ${route.notes}` : null,
    robloxPreflightSection,
    "",
    buildStylePackPromptSection(payload.stageId, stylePack),
    "",
    "## Scoped Input & Output Paths",
    `- Manifest: ${payload.contextPaths.manifestPath}`,
    `- Style Pack File: ${payload.contextPaths.stylePackPath}`,
    `- Target Version Dir (write artifacts/, previews/, qa_report.json, version.meta.json here): ${payload.contextPaths.targetVersionDir}`,
    `- Live Preview Dir (emit step_NNN.png, latest.png, live_meta.json${
      is3DStage ? ", AND checkpoint latest.glb" : ""
    } while working): ${payload.contextPaths.liveDir}`,
    payload.contextPaths.parentVersionDir
      ? `- Branch Parent Version (${payload.parentVersion}): ${payload.contextPaths.parentVersionDir}`
      : null,
    upstreamLines ? `\n## Pinned Upstream Artifacts\n${upstreamLines}` : null,
    payload.feedback
      ? `\n## Rejection / Parent Feedback\nDecision: ${payload.feedback.decision}\nTags: ${(payload.feedback.issueTags ?? []).join(", ")}\nNotes: ${payload.feedback.notes}`
      : null,
    payload.notes ? `\n## Revision Notes\n${payload.notes}` : null,
    "",
    "## Immutable Versioning & Gate Rules",
    "- NEVER overwrite an existing committed version directory.",
    "- Write outputs exclusively inside Target Version Dir and Live Preview Dir.",
    "- Record exact upstreamVersions and parentVersion in version.meta.json.",
    "- Stop in in_review state for human Wait-for-Me approval; never trigger downstream runs.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
