/* oxlint-disable t3code/no-untranslated-copy -- WildDeck integration store holds domain identifiers and English fallback summary strings. */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

import {
  CANONICAL_STAGE_IDS,
  deriveMultiTrackSidebarStatus,
  type CreatureSummary,
  type HydratedCreature,
  type LiveMeta,
  type ReasoningEffort,
  type SidebarStatus,
  type StageId,
} from "./contract";

const WILDDECK_CREATURE_SHELL_STORAGE_KEY = "t3code:wilddeck-creature-shell:v1";

export interface BoundStageThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly stageId: StageId;
  readonly subAssetKey?: string;
  readonly targetVersion: string;
  readonly provider?: string;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly options?: Record<string, string | boolean>;
  readonly boundAt: string;
}

export interface CreatureThreadEntry {
  readonly kind: "creature-studio";
  readonly t3ThreadId: string;
  readonly creatureSlug: string;
  readonly displayName: string;
  readonly currentStage: StageId;
  readonly activeStages: StageId[];
  readonly workingCount: number;
  readonly reviewCount: number;
  readonly summaryLabel: string;
  readonly activeVersion: string | null;
  readonly approvedVersion: string | null;
  readonly sidebarStatus: SidebarStatus;
  readonly stale: boolean;
  readonly staleStageCount: number;
  readonly thumbnailUrl: string | null;
  readonly updatedAt: string;
  readonly boundStageThreads: Partial<Record<StageId, BoundStageThreadRef>>;
  readonly subAssetBoundThreads: Record<string, BoundStageThreadRef>;
}

interface PersistedCreatureShellState {
  creaturesBySlug: Record<string, CreatureThreadEntry>;
  orderedSlugs: string[];
  hiddenSpecialistThreadIds: Record<string, true>;
  dismissedSlugs: Record<string, true>;
}

interface CreatureShellStoreState extends PersistedCreatureShellState {
  launcherOpen: boolean;
  openCreatureThread: (entry: CreatureThreadEntry) => void;
  ensureCreaturePlaceholder: (slug: string, displayName?: string) => CreatureThreadEntry;
  updateSidebarStatus: (
    slug: string,
    patch: Partial<Omit<CreatureThreadEntry, "kind" | "creatureSlug" | "t3ThreadId">>,
  ) => void;
  bindStageThread: (slug: string, ref: BoundStageThreadRef) => void;
  closeCreatureThread: (slug: string) => void;
  syncCreaturesFromDaemon: (summaries: readonly CreatureSummary[]) => void;
  setLauncherOpen: (open: boolean) => void;
}

export function makeCreatureThreadId(slug: string): string {
  return `wilddeck:${slug}`;
}

export function makeSubAssetBindKey(slug: string, stageId: StageId, subAssetKey: string): string {
  return `${slug}::${stageId}::${subAssetKey}`;
}

function createEmptyPersistedState(): PersistedCreatureShellState {
  return {
    creaturesBySlug: {},
    orderedSlugs: [],
    hiddenSpecialistThreadIds: {},
    dismissedSlugs: {},
  };
}

function readPersistedState(): PersistedCreatureShellState {
  if (typeof window === "undefined") {
    return createEmptyPersistedState();
  }
  try {
    const raw = window.localStorage.getItem(WILDDECK_CREATURE_SHELL_STORAGE_KEY);
    if (!raw) return createEmptyPersistedState();
    const parsed = JSON.parse(raw) as Partial<PersistedCreatureShellState> | null;
    if (!parsed || typeof parsed !== "object") return createEmptyPersistedState();

    const creaturesBySlug: Record<string, CreatureThreadEntry> = {};
    if (parsed.creaturesBySlug && typeof parsed.creaturesBySlug === "object") {
      for (const [slug, value] of Object.entries(parsed.creaturesBySlug)) {
        if (!value || typeof value !== "object") continue;
        const record = value as Partial<CreatureThreadEntry>;
        if (typeof record.creatureSlug !== "string" || record.creatureSlug.length === 0) continue;
        creaturesBySlug[slug] = {
          kind: "creature-studio",
          t3ThreadId:
            typeof record.t3ThreadId === "string"
              ? record.t3ThreadId
              : makeCreatureThreadId(record.creatureSlug),
          creatureSlug: record.creatureSlug,
          displayName:
            typeof record.displayName === "string" && record.displayName.length > 0
              ? record.displayName
              : record.creatureSlug,
          currentStage: record.currentStage ?? "00_brief",
          activeStages: Array.isArray(record.activeStages) ? record.activeStages : [],
          workingCount: typeof record.workingCount === "number" ? record.workingCount : 0,
          reviewCount: typeof record.reviewCount === "number" ? record.reviewCount : 0,
          summaryLabel: typeof record.summaryLabel === "string" ? record.summaryLabel : "Ready",
          activeVersion: typeof record.activeVersion === "string" ? record.activeVersion : null,
          approvedVersion:
            typeof record.approvedVersion === "string" ? record.approvedVersion : null,
          sidebarStatus: record.sidebarStatus ?? "needs-review",
          stale: Boolean(record.stale),
          staleStageCount: typeof record.staleStageCount === "number" ? record.staleStageCount : 0,
          thumbnailUrl: typeof record.thumbnailUrl === "string" ? record.thumbnailUrl : null,
          updatedAt:
            typeof record.updatedAt === "string" ? record.updatedAt : new Date().toISOString(),
          boundStageThreads:
            record.boundStageThreads && typeof record.boundStageThreads === "object"
              ? record.boundStageThreads
              : {},
          subAssetBoundThreads:
            record.subAssetBoundThreads && typeof record.subAssetBoundThreads === "object"
              ? record.subAssetBoundThreads
              : {},
        };
      }
    }

    const orderedSlugs = Array.isArray(parsed.orderedSlugs)
      ? parsed.orderedSlugs.filter(
          (slug): slug is string => typeof slug === "string" && slug in creaturesBySlug,
        )
      : Object.keys(creaturesBySlug);

    for (const slug of Object.keys(creaturesBySlug)) {
      if (!orderedSlugs.includes(slug)) orderedSlugs.push(slug);
    }

    const hiddenSpecialistThreadIds: Record<string, true> = {};
    if (parsed.hiddenSpecialistThreadIds && typeof parsed.hiddenSpecialistThreadIds === "object") {
      for (const [id, flag] of Object.entries(parsed.hiddenSpecialistThreadIds)) {
        if (flag === true && id.length > 0) {
          hiddenSpecialistThreadIds[id] = true;
        }
      }
    }

    const dismissedSlugs: Record<string, true> = {};
    if (parsed.dismissedSlugs && typeof parsed.dismissedSlugs === "object") {
      for (const [slug, flag] of Object.entries(parsed.dismissedSlugs)) {
        if (flag === true && slug.length > 0) {
          dismissedSlugs[slug] = true;
        }
      }
    }

    return {
      creaturesBySlug,
      orderedSlugs,
      hiddenSpecialistThreadIds,
      dismissedSlugs,
    };
  } catch {
    return createEmptyPersistedState();
  }
}

function writePersistedState(state: PersistedCreatureShellState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WILDDECK_CREATURE_SHELL_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing write failures.
  }
}

export function buildCreatureThreadEntry(
  summary: CreatureSummary,
  hydrated?: HydratedCreature,
  existing?: CreatureThreadEntry,
): CreatureThreadEntry {
  const existingBound = existing?.boundStageThreads ?? {};
  const existingSubAssets = existing?.subAssetBoundThreads ?? {};

  if (!hydrated) {
    const workingCount = summary.workingCount ?? 0;
    const reviewCount = summary.reviewCount ?? 0;
    const activeStages = summary.activeStages ?? [];
    const sidebarStatus: SidebarStatus =
      workingCount > 0
        ? "working"
        : reviewCount > 0 || activeStages.length > 0 || summary.approvedStagesCount === 0
          ? "needs-review"
          : "approved";
    const summaryLabel =
      [
        workingCount > 0 ? `${workingCount} working` : null,
        reviewCount > 0 ? `${reviewCount} review` : null,
      ]
        .filter((part): part is string => part !== null)
        .join(" · ") || `${summary.approvedStagesCount}/${summary.totalStages} approved`;

    return {
      kind: "creature-studio",
      t3ThreadId: existing?.t3ThreadId ?? makeCreatureThreadId(summary.slug),
      creatureSlug: summary.slug,
      displayName: summary.displayName,
      currentStage: summary.currentStage,
      activeStages,
      workingCount,
      reviewCount,
      summaryLabel,
      activeVersion: existing?.activeVersion ?? null,
      approvedVersion: existing?.approvedVersion ?? null,
      sidebarStatus,
      stale: summary.staleStagesCount > 0,
      staleStageCount: summary.staleStagesCount,
      thumbnailUrl: summary.thumbnailUrl ?? existing?.thumbnailUrl ?? null,
      updatedAt: summary.updatedAt,
      boundStageThreads: existingBound,
      subAssetBoundThreads: existingSubAssets,
    };
  }

  const liveStatuses: Partial<Record<StageId, LiveMeta["status"]>> = {};
  for (const stageId of CANONICAL_STAGE_IDS) {
    liveStatuses[stageId] = hydrated.stages[stageId]?.live.meta?.status;
  }

  const multi = deriveMultiTrackSidebarStatus(hydrated.state.stages, liveStatuses);
  const focused = hydrated.state.stages[hydrated.state.currentStage];

  return {
    kind: "creature-studio",
    t3ThreadId: existing?.t3ThreadId ?? makeCreatureThreadId(summary.slug),
    creatureSlug: summary.slug,
    displayName: summary.displayName,
    currentStage: hydrated.state.currentStage,
    activeStages: multi.activeStages,
    workingCount: multi.workingCount,
    reviewCount: multi.reviewCount,
    summaryLabel: multi.summaryLabel,
    activeVersion: focused?.activeVersion ?? null,
    approvedVersion: focused?.approvedVersion ?? null,
    sidebarStatus: multi.status,
    stale: summary.staleStagesCount > 0,
    staleStageCount: summary.staleStagesCount,
    thumbnailUrl: summary.thumbnailUrl,
    updatedAt: summary.updatedAt,
    boundStageThreads: existingBound,
    subAssetBoundThreads: existingSubAssets,
  };
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areCreatureEntriesEqual(a: CreatureThreadEntry, b: CreatureThreadEntry): boolean {
  return (
    a.t3ThreadId === b.t3ThreadId &&
    a.displayName === b.displayName &&
    a.currentStage === b.currentStage &&
    a.workingCount === b.workingCount &&
    a.reviewCount === b.reviewCount &&
    a.summaryLabel === b.summaryLabel &&
    a.activeVersion === b.activeVersion &&
    a.approvedVersion === b.approvedVersion &&
    a.sidebarStatus === b.sidebarStatus &&
    a.stale === b.stale &&
    a.staleStageCount === b.staleStageCount &&
    a.thumbnailUrl === b.thumbnailUrl &&
    a.updatedAt === b.updatedAt &&
    areStringArraysEqual(a.activeStages, b.activeStages)
  );
}

function formatPlaceholderCreatureEntry(slug: string, displayName?: string): CreatureThreadEntry {
  return {
    kind: "creature-studio",
    t3ThreadId: makeCreatureThreadId(slug),
    creatureSlug: slug,
    displayName: displayName ?? slug,
    currentStage: "00_brief",
    activeStages: [],
    workingCount: 0,
    reviewCount: 0,
    summaryLabel: "Connecting…",
    activeVersion: null,
    approvedVersion: null,
    sidebarStatus: "needs-review",
    stale: false,
    staleStageCount: 0,
    thumbnailUrl: null,
    updatedAt: new Date().toISOString(),
    boundStageThreads: {},
    subAssetBoundThreads: {},
  };
}

const initialPersisted = readPersistedState();

export const useCreatureShellStore = create<CreatureShellStoreState>((set, get) => ({
  ...initialPersisted,
  launcherOpen: false,

  openCreatureThread: (entry) => {
    set((state) => {
      const existing = state.creaturesBySlug[entry.creatureSlug];
      const merged: CreatureThreadEntry = {
        ...entry,
        boundStageThreads: {
          ...existing?.boundStageThreads,
          ...entry.boundStageThreads,
        },
        subAssetBoundThreads: {
          ...existing?.subAssetBoundThreads,
          ...entry.subAssetBoundThreads,
        },
      };
      const nextBySlug = {
        ...state.creaturesBySlug,
        [entry.creatureSlug]: merged,
      };
      const nextOrdered = [
        entry.creatureSlug,
        ...state.orderedSlugs.filter((slug) => slug !== entry.creatureSlug),
      ];
      const nextDismissed = { ...state.dismissedSlugs };
      delete nextDismissed[entry.creatureSlug];
      writePersistedState({
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: state.hiddenSpecialistThreadIds,
        dismissedSlugs: nextDismissed,
      });
      return {
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        dismissedSlugs: nextDismissed,
      };
    });
  },

  ensureCreaturePlaceholder: (slug, displayName) => {
    const state = get();
    const existing = state.creaturesBySlug[slug];
    if (existing) {
      if (state.dismissedSlugs[slug]) {
        set((curr) => {
          const nextDismissed = { ...curr.dismissedSlugs };
          delete nextDismissed[slug];
          writePersistedState({
            creaturesBySlug: curr.creaturesBySlug,
            orderedSlugs: curr.orderedSlugs,
            hiddenSpecialistThreadIds: curr.hiddenSpecialistThreadIds,
            dismissedSlugs: nextDismissed,
          });
          return { dismissedSlugs: nextDismissed };
        });
      }
      return existing;
    }
    const created = formatPlaceholderCreatureEntry(slug, displayName);
    state.openCreatureThread(created);
    return created;
  },

  updateSidebarStatus: (slug, patch) => {
    set((state) => {
      const existing =
        state.creaturesBySlug[slug] ?? formatPlaceholderCreatureEntry(slug, patch.displayName);
      const definedPatch: Partial<CreatureThreadEntry> = {};
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) {
          (definedPatch as Record<string, unknown>)[key] = value;
        }
      }
      const updated: CreatureThreadEntry = {
        ...existing,
        ...definedPatch,
        kind: "creature-studio",
        creatureSlug: slug,
        t3ThreadId: existing.t3ThreadId,
      };
      const nextBySlug = {
        ...state.creaturesBySlug,
        [slug]: updated,
      };
      const nextOrdered = state.orderedSlugs.includes(slug)
        ? state.orderedSlugs
        : [slug, ...state.orderedSlugs];
      writePersistedState({
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: state.hiddenSpecialistThreadIds,
        dismissedSlugs: state.dismissedSlugs,
      });
      return {
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
      };
    });
  },

  bindStageThread: (slug, ref) => {
    set((state) => {
      const existing = state.creaturesBySlug[slug] ?? formatPlaceholderCreatureEntry(slug);
      const nextBoundStageThreads: Partial<Record<StageId, BoundStageThreadRef>> = {
        ...existing.boundStageThreads,
        [ref.stageId]: ref,
      };
      const nextSubAssetBoundThreads = ref.subAssetKey
        ? {
            ...existing.subAssetBoundThreads,
            [makeSubAssetBindKey(slug, ref.stageId, ref.subAssetKey)]: ref,
          }
        : existing.subAssetBoundThreads;

      const updated: CreatureThreadEntry = {
        ...existing,
        boundStageThreads: nextBoundStageThreads,
        subAssetBoundThreads: nextSubAssetBoundThreads,
      };
      const nextBySlug = {
        ...state.creaturesBySlug,
        [slug]: updated,
      };
      const nextOrdered = state.orderedSlugs.includes(slug)
        ? state.orderedSlugs
        : [slug, ...state.orderedSlugs];
      const nextHidden: Record<string, true> = {
        ...state.hiddenSpecialistThreadIds,
        [ref.threadId]: true,
      };
      writePersistedState({
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: nextHidden,
        dismissedSlugs: state.dismissedSlugs,
      });
      return {
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: nextHidden,
      };
    });
  },

  closeCreatureThread: (slug) => {
    set((state) => {
      const nextBySlug = { ...state.creaturesBySlug };
      delete nextBySlug[slug];
      const nextOrdered = state.orderedSlugs.filter((item) => item !== slug);
      const nextDismissed: Record<string, true> = {
        ...state.dismissedSlugs,
        [slug]: true,
      };
      writePersistedState({
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: state.hiddenSpecialistThreadIds,
        dismissedSlugs: nextDismissed,
      });
      return {
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        dismissedSlugs: nextDismissed,
      };
    });
  },

  syncCreaturesFromDaemon: (summaries) => {
    if (summaries.length === 0) return;
    set((state) => {
      let changed = false;
      const nextBySlug = { ...state.creaturesBySlug };
      const nextOrdered = [...state.orderedSlugs];

      for (const summary of summaries) {
        if (!summary || typeof summary.slug !== "string" || summary.slug.length === 0) {
          continue;
        }
        if (state.dismissedSlugs[summary.slug]) {
          continue;
        }

        const existing = nextBySlug[summary.slug];
        if (!existing) {
          nextBySlug[summary.slug] = buildCreatureThreadEntry(summary);
          if (!nextOrdered.includes(summary.slug)) {
            nextOrdered.push(summary.slug);
          }
          changed = true;
          continue;
        }

        const fresh = buildCreatureThreadEntry(summary, undefined, existing);
        const summaryHasLiveCounts =
          summary.workingCount !== undefined || summary.reviewCount !== undefined;
        const existingIsPlaceholder = existing.summaryLabel === "Connecting…";
        const existingHasLiveActiveState =
          existing.workingCount > 0 ||
          existing.reviewCount > 0 ||
          existing.sidebarStatus === "working" ||
          existing.sidebarStatus === "error";
        const summaryClearsActiveState =
          (summary.activeStages?.length ?? 0) === 0 && summary.updatedAt > existing.updatedAt;
        const useFreshStatus =
          summaryHasLiveCounts ||
          existingIsPlaceholder ||
          !existingHasLiveActiveState ||
          summaryClearsActiveState;

        const merged: CreatureThreadEntry = {
          ...fresh,
          workingCount: useFreshStatus ? fresh.workingCount : existing.workingCount,
          reviewCount: useFreshStatus ? fresh.reviewCount : existing.reviewCount,
          summaryLabel: useFreshStatus ? fresh.summaryLabel : existing.summaryLabel,
          sidebarStatus: useFreshStatus ? fresh.sidebarStatus : existing.sidebarStatus,
        };

        if (!areCreatureEntriesEqual(existing, merged)) {
          nextBySlug[summary.slug] = merged;
          changed = true;
        }
        if (!nextOrdered.includes(summary.slug)) {
          nextOrdered.push(summary.slug);
          changed = true;
        }
      }

      if (!changed) {
        return state;
      }

      writePersistedState({
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
        hiddenSpecialistThreadIds: state.hiddenSpecialistThreadIds,
        dismissedSlugs: state.dismissedSlugs,
      });

      return {
        creaturesBySlug: nextBySlug,
        orderedSlugs: nextOrdered,
      };
    });
  },

  setLauncherOpen: (open) => {
    set({ launcherOpen: open });
  },
}));

export function getBoundStageThreadsIdMap(slug: string): Partial<Record<StageId, string>> {
  const entry = useCreatureShellStore.getState().creaturesBySlug[slug];
  if (!entry) return {};
  const result: Partial<Record<StageId, string>> = {};
  for (const [stageId, bound] of Object.entries(entry.boundStageThreads)) {
    if (bound) {
      result[stageId as StageId] = bound.threadId;
    }
  }
  return result;
}

export function getBoundStageThreadRef(
  slug: string,
  stageId?: StageId,
  subAssetKey?: string,
): BoundStageThreadRef | null {
  const entry = useCreatureShellStore.getState().creaturesBySlug[slug];
  if (!entry) return null;
  if (stageId && subAssetKey) {
    const sub = entry.subAssetBoundThreads[makeSubAssetBindKey(slug, stageId, subAssetKey)];
    if (sub) return sub;
  }
  if (stageId) {
    return entry.boundStageThreads[stageId] ?? null;
  }
  const focused = entry.boundStageThreads[entry.currentStage];
  if (focused) return focused;
  for (const candidate of Object.values(entry.boundStageThreads)) {
    if (candidate) return candidate;
  }
  return null;
}
