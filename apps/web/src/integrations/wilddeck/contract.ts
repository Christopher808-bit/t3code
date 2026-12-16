/* oxlint-disable t3code/no-untranslated-copy -- WildDeck integration contract keeps domain-specific model labels isolated from upstream locale catalogs. */
const DEFAULT_CREATURE_STUDIO_PORT = 4317;
export const WILDDECK_WORKSPACE_ROOT = "/home/christopher/Projects/WildDeck Roblox Game";
const CREATURE_STUDIO_DIR = `${WILDDECK_WORKSPACE_ROOT}/tools/creature-studio`;
export const CREATURE_STUDIO_START_COMMAND = `cd "${CREATURE_STUDIO_DIR}" && npm run start`;

const PORT_OVERRIDE_KEY = "t3code:wilddeck-creature-studio-port";

export function getCreatureStudioPort(): number {
  if (typeof window === "undefined") return DEFAULT_CREATURE_STUDIO_PORT;
  try {
    const raw = window.localStorage.getItem(PORT_OVERRIDE_KEY);
    if (!raw) return DEFAULT_CREATURE_STUDIO_PORT;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535
      ? parsed
      : DEFAULT_CREATURE_STUDIO_PORT;
  } catch {
    return DEFAULT_CREATURE_STUDIO_PORT;
  }
}

export function getCreatureStudioBaseUrl(): string {
  return `http://localhost:${getCreatureStudioPort()}`;
}

export const CANONICAL_STAGE_IDS = [
  "00_brief",
  "01_concept",
  "02_blueprint_2d",
  "03_master_3d",
  "04_retopo_bake",
  "05_rig",
  "06_animations",
  "07_vfx_sfx",
  "08_card_art",
  "09_luau_preview",
  "10a_roblox_staging",
  "10b_roblox_main",
] as const;

export type StageId = (typeof CANONICAL_STAGE_IDS)[number];

const SUBASSET_STAGE_IDS = ["02_blueprint_2d", "06_animations", "07_vfx_sfx"] as const;
void SUBASSET_STAGE_IDS;

export const STAGE_DEPENDENCIES: Record<StageId, readonly StageId[]> = {
  "00_brief": [],
  "01_concept": ["00_brief"],
  "02_blueprint_2d": ["01_concept"],
  "03_master_3d": ["02_blueprint_2d"],
  "04_retopo_bake": ["03_master_3d"],
  "05_rig": ["04_retopo_bake"],
  "06_animations": ["05_rig"],
  "07_vfx_sfx": ["01_concept"],
  "08_card_art": ["05_rig"],
  "09_luau_preview": ["04_retopo_bake", "05_rig", "06_animations", "07_vfx_sfx", "08_card_art"],
  "10a_roblox_staging": ["09_luau_preview"],
  "10b_roblox_main": ["10a_roblox_staging"],
};

export const CREATURE_ARCHETYPES = [
  "quadruped",
  "biped_creature",
  "avian_winged",
  "floating_construct",
] as const;
export type CreatureArchetype = (typeof CREATURE_ARCHETYPES)[number];

export const SIZE_TIERS = ["small", "medium", "large"] as const;
export type SizeTier = (typeof SIZE_TIERS)[number];

export const SIZE_TIER_STUDS: Record<SizeTier, { min: number; max: number }> = {
  small: { min: 3.0, max: 4.0 },
  medium: { min: 5.0, max: 7.0 },
  large: { min: 8.0, max: 12.0 },
};

export const CORE_ANIMATIONS = ["idle", "move", "alert", "attack_primary", "hit", "death"] as const;

export type SidebarStatus = "working" | "needs-review" | "approved" | "error";

export type StageStatus = "pending" | "ready" | "running" | "in_review" | "approved" | "rejected";

export type VersionStatus = "draft" | "in_review" | "approved" | "rejected";
export type QaStatus = "pass" | "fail" | "pending";
export type ModelProvider = "codex" | "antigravity" | "claudeAgent" | (string & {});
export type ReasoningEffort =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent"
  | "ultrathink"
  | (string & {});

export interface ModelRouteSpec {
  provider: ModelProvider;
  model: string;
  label: string;
  options: {
    reasoningEffort?: ReasoningEffort;
    thought_level?: ReasoningEffort;
    effort?: ReasoningEffort;
    [optionId: string]: string | boolean | undefined;
  };
  requiredTools: string[];
  notes?: string;
}

export interface ModelCatalogEntry {
  provider: ModelProvider;
  model: string;
  label: string;
  optionKey: string;
  optionValues: string[];
  defaultOptionValue: string;
  pricingPer1M: {
    input: number;
    cachedInput: number;
    output: number;
  };
}

export interface StageModelAssignment {
  provider: ModelProvider;
  model: string;
  options: Record<string, string>;
}

export interface PipelineModelsConfig {
  schemaVersion: 1;
  updatedAt: string;
  modelCatalog: ModelCatalogEntry[];
  toolUnitCosts: {
    nanoBananaImageUsd: number;
    elevenLabsSfxUsd: number;
  };
  stages: Record<StageId, StageModelAssignment>;
}

export type UsageSource = "t3_turn" | "manual_tool" | "demo_seed";

export interface UsageUpsertPayload {
  id: string;
  ts: string;
  creatureSlug: string;
  stageId: StageId;
  versionId: string | null;
  subAssetKey?: string;
  threadId?: string | null;
  provider: string;
  model: string;
  effortOrThought?: string;
  source: UsageSource;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  imageGenerations?: number;
  sfxGenerations?: number;
  estimatedCostUsd?: number;
  note?: string;
}

const ASTRA_HIGH_BASE = {
  provider: "codex" as const,
  model: "gpt-6.3-astra" as const,
  label: "GPT 6.3 Astra · High" as const,
  options: { reasoningEffort: "high" as const },
};

const GEMINI_NEON_HIGH_BASE = {
  provider: "antigravity" as const,
  model: "gemini-4-neon" as const,
  label: "Gemini 4 Neon · High" as const,
  options: { thought_level: "high" as const },
};

export const STAGE_MODEL_MATRIX: Record<StageId, ModelRouteSpec> = {
  "00_brief": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["filesystem"],
    notes: "Brief, archetype, sizeTier, animation roster & Style Pack version lock",
  },
  "01_concept": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["nano-banana-image-generator", "filesystem"],
    notes: "Hero silhouette & elemental concept via Nano Banana image-generator",
  },
  "02_blueprint_2d": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["nano-banana-image-generator", "filesystem"],
    notes: "To-scale ortho sheets, texture callouts, solid Color-ID segmentation [subassets]",
  },
  "03_master_3d": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["blender-5.3.1", "filesystem"],
    notes: "High-poly sculpt in headless Blender 5.3.1 + dual live PNG/GLB stream",
  },
  "04_retopo_bake": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["blender-5.3.1", "filesystem"],
    notes: "<=20,000 tris hard cap, 6k-12k target, UV + High-to-Low PBR bake + live.glb",
  },
  "05_rig": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["blender-5.3.1", "filesystem"],
    notes: "Color-ID guided weights, Root=0 weight, <=4 weights/vert, _Att sockets + live.glb",
  },
  "06_animations": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["blender-5.3.1", "filesystem"],
    notes:
      "Blender 5.3.1 Action Slots + pose_markers (6 core + optional attack_special) [subassets]",
  },
  "07_vfx_sfx": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["elevenlabs-mcp", "blender-5.3.1-vse", "filesystem"],
    notes:
      "Parallel after 01_concept; ElevenLabs MCP SFX + optional Blender VSE A/V mux once 06 ready",
  },
  "08_card_art": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["blender-5.3.1", "nano-banana-image-generator", "filesystem"],
    notes:
      "Parallel after 05_rig; 3D Cycles beauty pose + full-bleed 3:4 portrait splash art ONLY (no text/stats/borders)",
  },
  "09_luau_preview": {
    ...ASTRA_HIGH_BASE,
    requiredTools: ["filesystem", "roblox-studio-mcp"],
    notes: "Draft editable after 00_brief; Final QA gate requires 04, 05, 06, 07, 08 approved",
  },
  "10a_roblox_staging": {
    ...GEMINI_NEON_HIGH_BASE,
    requiredTools: ["roblox-studio-mcp", "filesystem"],
    notes:
      "Dedicated WildDeck_CreatureSandbox (groupId=232126436), UnitTest, SceneAnalysisService, Play Solo capture",
  },
  "10b_roblox_main": {
    ...GEMINI_NEON_HIGH_BASE,
    requiredTools: ["roblox-studio-mcp", "filesystem"],
    notes: "Clean promotion to Main WildDeck Place (zero test clutter)",
  },
};

export interface LiveMeta {
  stageId?: StageId;
  status?: "idle" | "running" | "completed" | "failed";
  currentStep?: number;
  totalSteps?: number;
  message?: string;
  model?: string;
  startedAt?: string;
  updatedAt?: string;
  elapsedSec?: number;
}

export interface StageState {
  status: StageStatus;
  unlocked: boolean;
  readyToStart: boolean;
  activeVersion: string | null;
  approvedVersion: string | null;
  stale: boolean;
  staleReason: string | null;
  threadId: string | null;
  updatedAt: string;
}

export function deriveMultiTrackSidebarStatus(
  stages: Record<StageId, Pick<StageState, "status">>,
  liveStatuses?: Partial<Record<StageId, LiveMeta["status"]>>,
): {
  status: SidebarStatus;
  activeStages: StageId[];
  workingCount: number;
  reviewCount: number;
  summaryLabel: string;
} {
  let workingCount = 0;
  let reviewCount = 0;
  let hasError = false;
  let approvedCount = 0;
  const activeStages: StageId[] = [];

  for (const stageId of CANONICAL_STAGE_IDS) {
    const stageEntry = stages[stageId];
    if (!stageEntry) continue;
    const s = stageEntry.status;
    const live = liveStatuses?.[stageId];
    if (s === "running" || live === "running") {
      workingCount += 1;
      activeStages.push(stageId);
    } else if (s === "in_review") {
      reviewCount += 1;
      activeStages.push(stageId);
    }
    if (s === "rejected" || live === "failed") {
      hasError = true;
    }
    if (s === "approved") {
      approvedCount += 1;
    }
  }

  const status: SidebarStatus = hasError
    ? "error"
    : workingCount > 0
      ? "working"
      : reviewCount > 0
        ? "needs-review"
        : approvedCount > 0
          ? "approved"
          : "needs-review";

  const parts: string[] = [];
  if (workingCount > 0) parts.push(`${workingCount} working`);
  if (reviewCount > 0) parts.push(`${reviewCount} review`);
  if (hasError && parts.length === 0) parts.push("Needs attention");
  if (parts.length === 0) {
    parts.push(
      approvedCount === CANONICAL_STAGE_IDS.length
        ? "All approved"
        : `${approvedCount}/${CANONICAL_STAGE_IDS.length} approved`,
    );
  }

  return {
    status,
    activeStages,
    workingCount,
    reviewCount,
    summaryLabel: parts.join(" · "),
  };
}

export interface CreatureStats {
  hp: number;
  attack: number;
  defense: number;
  speed: number;
  cost: number;
}

export interface CreatureManifest {
  slug: string;
  displayName: string;
  archetype: string;
  sizeTier: SizeTier;
  element: string;
  rarity: string;
  styleBibleVersion?: string;
  stylePackVersion: string;
  stylePackHash: string | null;
  stats: CreatureStats;
  animations: string[];
  vfxSfxCues: string[];
  createdAt: string;
}

export interface CreatureState {
  schemaVersion: number;
  slug: string;
  currentStage: StageId;
  activeStages: StageId[];
  stages: Record<StageId, StageState>;
}

export interface StylePackStageRule {
  summary?: string;
  checklist?: string[];
  promptDirectives?: string[];
  qaThresholds?: Record<string, number | string | boolean>;
  toolParams?: Record<string, unknown>;
}

export interface StylePack {
  schemaVersion: number;
  stylePackVersion: string;
  status: "draft_uncalibrated" | "locked" | "uncalibrated";
  updatedAt?: string;
  globalRules?: {
    silhouettePhilosophy?: string;
    proportionRatios?: string | Record<string, unknown>;
    paletteEnvelope603010?: string | Record<string, unknown>;
    forbiddenRules?: string[];
    surfaceFinish?: string | Record<string, unknown>;
    lightingPreset?: string | Record<string, unknown>;
  } | null;
  anchors?: {
    masterCreaturePaths?: string[];
    cardStylePaths?: string[];
    paletteSwatchPath?: string;
  } | null;
  stageRules?: Partial<Record<StageId, StylePackStageRule>> & Record<string, StylePackStageRule>;
}

export interface ActivePointer {
  activeVersion: string | null;
  approvedVersion: string | null;
  updatedAt: string;
}

export interface ChatAttachment {
  name: string;
  url?: string;
  kind?: string;
}

export interface ChatEntry {
  ts: string;
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  model?: string;
  content: string;
  attachments?: ChatAttachment[];
  subAssetKey?: string;
}

export interface FeedbackRecord {
  decision: "approved" | "rejected";
  notes: string;
  issueTags: string[];
  targetParentVersion?: string | null;
  timestamp: string;
}

export interface CreatureSummary {
  slug: string;
  displayName: string;
  archetype: string;
  sizeTier: SizeTier;
  element: string;
  rarity: string;
  currentStage: StageId;
  activeStages: StageId[];
  workingCount?: number;
  reviewCount?: number;
  approvedStagesCount: number;
  totalStages: number;
  staleStagesCount: number;
  updatedAt: string;
  thumbnailUrl: string | null;
}

export interface ListCreaturesResponse {
  creatures: CreatureSummary[];
  workspaceRoot: string;
}

export interface CreateCreatureRequest {
  slug: string;
  displayName: string;
  archetype: CreatureArchetype;
  sizeTier: SizeTier;
  element: string;
  rarity: string;
  styleBibleVersion?: string;
  stylePackVersion?: string;
  stylePackHash?: string;
  stats?: Partial<CreatureStats>;
  animations?: string[];
  vfxSfxCues?: string[];
}

export interface SeedDemoResponse {
  seeded: boolean;
  slug?: string;
  state?: CreatureState;
  creature?: HydratedCreature;
}

export interface HydratedCreature {
  manifest: CreatureManifest;
  state: CreatureState;
  stages: Record<
    StageId,
    {
      active: ActivePointer;
      live: {
        latestUrl: string | null;
        latestGlbUrl: string | null;
        meta: LiveMeta | null;
      };
      staleness: {
        stale: boolean;
        staleReason: string | null;
      };
    }
  >;
}

export interface BridgeReadyPayload {
  bridgeNonce: string;
  t3ThreadId: string | null;
  protocolVersion: "2.1";
  currentStage?: StageId;
  activeStages?: StageId[];
  activeVersion?: string | null;
  sidebarStatus?: SidebarStatus;
  workingCount?: number;
  reviewCount?: number;
  summaryLabel?: string;
  thumbnailUrl?: string | null;
}

export interface StageDispatchContextPaths {
  manifestPath: string;
  stylePackPath: string;
  stageDir: string;
  targetVersionDir: string;
  liveDir: string;
  parentVersionDir?: string | null;
  upstreamArtifactDirs: Partial<Record<StageId, string>>;
}

export interface StageDispatchPayload {
  bridgeNonce: string;
  dispatchId?: string;
  t3ThreadId?: string;
  stageId: StageId;
  subAssetKey?: string;
  targetVersion?: string;
  parentVersion?: string | null;
  upstreamVersions?: Partial<Record<StageId, string>>;
  notes?: string;
  feedback?: FeedbackRecord | null;
  modelOverride?: string;
  stylePackVersion?: string;
  stylePackHash?: string;
  contextPaths?: Partial<StageDispatchContextPaths>;
}

export interface StageChatSendPayload {
  bridgeNonce: string;
  stageId: StageId;
  subAssetKey?: string;
  threadId: string | null;
  messageId: string;
  content: string;
  attachments?: ChatAttachment[];
}

export interface SidebarStatusPayload {
  bridgeNonce: string;
  t3ThreadId: string;
  displayName: string;
  currentStage: StageId;
  activeStages: StageId[];
  workingCount: number;
  reviewCount: number;
  summaryLabel: string;
  activeVersion: string | null;
  approvedVersion: string | null;
  status: SidebarStatus;
  stale: boolean;
  staleStageCount: number;
  thumbnailUrl?: string | null;
  updatedAt: string;
}

export interface ThreadOpenRawPayload {
  bridgeNonce: string;
  stageId: StageId;
  subAssetKey?: string;
  versionId?: string;
  threadId: string | null;
}

export interface StageStopPayload {
  bridgeNonce: string;
  stageId: StageId;
  subAssetKey?: string;
  threadId?: string | null;
  reason?: string;
}

export type CreatureToHostMessage =
  | {
      source: "wilddeck-creature-studio";
      type: "bridge.ready";
      creatureSlug: string;
      payload: BridgeReadyPayload;
    }
  | {
      source: "wilddeck-creature-studio";
      type: "stage.dispatch";
      creatureSlug: string;
      payload: StageDispatchPayload;
    }
  | {
      source: "wilddeck-creature-studio";
      type: "stage.stop";
      creatureSlug: string;
      payload: StageStopPayload;
    }
  | {
      source: "wilddeck-creature-studio";
      type: "stage.chat.send";
      creatureSlug: string;
      payload: StageChatSendPayload;
    }
  | {
      source: "wilddeck-creature-studio";
      type: "sidebar.status";
      creatureSlug: string;
      payload: SidebarStatusPayload;
    }
  | {
      source: "wilddeck-creature-studio";
      type: "thread.openRaw";
      creatureSlug: string;
      payload: ThreadOpenRawPayload;
    };

export interface ThemeTokensPayload {
  mode: "dark" | "light";
  cssVars: Record<string, string>;
}

export interface ActiveStageRunInfo {
  stageId: StageId;
  subAssetKey?: string;
  targetVersion: string;
  threadId: string;
  provider?: ModelProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  options?: Record<string, string | boolean>;
  startedAt: string;
}

export interface HostInitPayload {
  bridgeNonce: string;
  t3ThreadId: string;
  daemonUrl: string;
  workspaceRoot: string;
  hostOrigin: string;
  theme: ThemeTokensPayload;
  boundStageThreads: Partial<Record<StageId, string>>;
  activeRuns: ActiveStageRunInfo[];
}

export interface StageThreadBoundPayload {
  bridgeNonce: string;
  stageId: StageId;
  subAssetKey?: string;
  targetVersion: string;
  threadId: string;
  provider: ModelProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  boundAt: string;
}

export interface StageChatEventPayload {
  bridgeNonce: string;
  stageId: StageId;
  subAssetKey?: string;
  threadId: string;
  eventKind: "delta" | "committed" | "tool_progress" | "status" | "error";
  entry?: ChatEntry;
  deltaText?: string;
  messageId?: string;
  toolName?: string;
  status?: string;
  statusText?: string;
  errorMessage?: string;
}

export type HostToCreatureMessage =
  | {
      source: "t3-shell";
      type: "host.init";
      creatureSlug: string;
      payload: HostInitPayload;
    }
  | {
      source: "t3-shell";
      type: "stage.threadBound";
      creatureSlug: string;
      payload: StageThreadBoundPayload;
    }
  | {
      source: "t3-shell";
      type: "stage.chat.event";
      creatureSlug: string;
      payload: StageChatEventPayload;
    }
  | {
      source: "t3-shell";
      type: "theme.change";
      creatureSlug: string;
      payload: ThemeTokensPayload & { bridgeNonce: string };
    };

export function isValidStageId(value: string): value is StageId {
  return (CANONICAL_STAGE_IDS as readonly string[]).includes(value);
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-_]{1,63}$/.test(slug);
}
