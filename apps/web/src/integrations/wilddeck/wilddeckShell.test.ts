import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  CANONICAL_STAGE_IDS,
  STAGE_DEPENDENCIES,
  STAGE_MODEL_MATRIX,
  WILDDECK_WORKSPACE_ROOT,
  deriveMultiTrackSidebarStatus,
  type CreatureSummary,
  type HydratedCreature,
  type StageId,
  type StageState,
} from "./contract";
import {
  isCreatureSlashCommand,
  parseCreatureSlashCommand,
  unwrapHydratedCreature,
} from "./creatureCommandHandler";
import {
  buildCreatureThreadEntry,
  getBoundStageThreadRef,
  getBoundStageThreadsIdMap,
  useCreatureShellStore,
} from "./creatureShellStore";
import { normalizeStageDispatchPayload } from "./stageDispatcher";

function makeStages(
  overrides: Partial<Record<StageId, StageState["status"]>> = {},
): Record<StageId, Pick<StageState, "status">> {
  const result = {} as Record<StageId, Pick<StageState, "status">>;
  for (const stageId of CANONICAL_STAGE_IDS) {
    result[stageId] = { status: overrides[stageId] ?? "pending" };
  }
  return result;
}

function makeSummary(overrides: Partial<CreatureSummary> = {}): CreatureSummary {
  return {
    slug: "ember-lynx-demo",
    displayName: "Ember Lynx",
    archetype: "quadruped",
    sizeTier: "medium",
    element: "Fire",
    rarity: "Rare",
    currentStage: "03_master_3d",
    activeStages: ["03_master_3d"],
    approvedStagesCount: 3,
    totalStages: 12,
    staleStagesCount: 0,
    updatedAt: "2026-12-15T10:00:00.000Z",
    thumbnailUrl: "/api/creatures/ember-lynx-demo/files/card.png",
    ...overrides,
  };
}

describe("WildDeck thin shell", () => {
  beforeEach(() => {
    useCreatureShellStore.setState({
      creaturesBySlug: {},
      orderedSlugs: [],
      hiddenSpecialistThreadIds: {},
      dismissedSlugs: {},
      launcherOpen: false,
    });
  });

  it("parses /creature slash commands cleanly", () => {
    expect(isCreatureSlashCommand("/creature")).toBe(true);
    expect(isCreatureSlashCommand("/creature seed-demo")).toBe(true);
    expect(isCreatureSlashCommand("/creatures")).toBe(false);
    expect(parseCreatureSlashCommand("/creature")).toEqual({ rawArgs: "" });
    expect(parseCreatureSlashCommand("  /creature new frost-fang  ")).toEqual({
      rawArgs: "new frost-fang",
    });
    expect(parseCreatureSlashCommand("/creature raw emberlyn 03_master_3d")).toEqual({
      rawArgs: "raw emberlyn 03_master_3d",
    });
  });

  it("routes all 12 canonical stages uniformly to codex gpt-6.3-astra high", () => {
    expect(CANONICAL_STAGE_IDS).toHaveLength(12);
    for (const stageId of CANONICAL_STAGE_IDS) {
      const route = STAGE_MODEL_MATRIX[stageId];
      expect(route.provider).toBe("codex");
      expect(route.model).toBe("gpt-6.3-astra");
      expect(route.options.reasoningEffort).toBe("high");
    }
    expect(STAGE_DEPENDENCIES["07_vfx_sfx"]).toEqual(["01_concept"]);
    expect(STAGE_DEPENDENCIES["08_card_art"]).toEqual(["05_rig"]);
  });

  it("derives multi-track sidebar summaries across concurrent stages", () => {
    const derived = deriveMultiTrackSidebarStatus(
      makeStages({
        "00_brief": "approved",
        "01_concept": "approved",
        "03_master_3d": "running",
        "06_animations": "running",
        "07_vfx_sfx": "in_review",
      }),
    );
    expect(derived.status).toBe("working");
    expect(derived.workingCount).toBe(2);
    expect(derived.reviewCount).toBe(1);
    expect(derived.summaryLabel).toBe("2 working · 1 review");
    expect(derived.activeStages).toEqual(["03_master_3d", "06_animations", "07_vfx_sfx"]);
  });

  it("tracks multiple concurrent creature threads and bound specialist stage threads", () => {
    const store = useCreatureShellStore.getState();
    store.ensureCreaturePlaceholder("ember-lynx-demo", "Ember Lynx");
    store.ensureCreaturePlaceholder("frost-fang", "Frost Fang");

    store.bindStageThread("ember-lynx-demo", {
      environmentId: EnvironmentId.make("env-local"),
      threadId: ThreadId.make("thread-3d"),
      stageId: "03_master_3d",
      targetVersion: "v001",
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
      boundAt: "2026-12-15T00:00:00.000Z",
    });

    expect(useCreatureShellStore.getState().orderedSlugs).toEqual([
      "frost-fang",
      "ember-lynx-demo",
    ]);
    expect(getBoundStageThreadsIdMap("ember-lynx-demo")).toEqual({
      "03_master_3d": "thread-3d",
    });
    expect(getBoundStageThreadRef("ember-lynx-demo", "03_master_3d")?.threadId).toBe("thread-3d");
    expect(
      useCreatureShellStore.getState().hiddenSpecialistThreadIds[ThreadId.make("thread-3d")],
    ).toBe(true);
  });

  it("auto-populates non-dismissed creatures via syncCreaturesFromDaemon and preserves live bindings", () => {
    const store = useCreatureShellStore.getState();
    store.openCreatureThread({
      ...buildCreatureThreadEntry(
        makeSummary({
          slug: "ember-lynx-demo",
          workingCount: 1,
          reviewCount: 1,
          updatedAt: "2026-12-15T10:00:00.000Z",
        }),
      ),
      activeVersion: "v002",
      approvedVersion: "v001",
    });
    store.bindStageThread("ember-lynx-demo", {
      environmentId: EnvironmentId.make("env-local"),
      threadId: ThreadId.make("thread-bound-1"),
      stageId: "03_master_3d",
      targetVersion: "v002",
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
      boundAt: "2026-12-15T10:00:00.000Z",
    });

    store.syncCreaturesFromDaemon([
      makeSummary({
        slug: "ember-lynx-demo",
        displayName: "Ember Lynx Updated",
        staleStagesCount: 2,
        updatedAt: "2026-12-15T10:05:00.000Z",
      }),
      makeSummary({
        slug: "frost-fang",
        displayName: "Frost Fang",
        currentStage: "01_concept",
        activeStages: [],
        approvedStagesCount: 1,
        thumbnailUrl: null,
      }),
    ]);

    const state = useCreatureShellStore.getState();
    expect(state.orderedSlugs).toEqual(["ember-lynx-demo", "frost-fang"]);
    const ember = state.creaturesBySlug["ember-lynx-demo"];
    expect(ember?.displayName).toBe("Ember Lynx Updated");
    expect(ember?.stale).toBe(true);
    expect(ember?.staleStageCount).toBe(2);
    expect(ember?.activeVersion).toBe("v002");
    expect(ember?.approvedVersion).toBe("v001");
    expect(ember?.summaryLabel).toBe("1 working · 1 review");
    expect(ember?.sidebarStatus).toBe("working");
    expect(ember?.boundStageThreads["03_master_3d"]?.threadId).toBe("thread-bound-1");

    expect(state.creaturesBySlug["frost-fang"]?.displayName).toBe("Frost Fang");
    expect(state.creaturesBySlug["frost-fang"]?.summaryLabel).toBe("1/12 approved");
  });

  it("replaces placeholder status and clears stale live active status when summary advances", () => {
    const store = useCreatureShellStore.getState();
    store.ensureCreaturePlaceholder("placeholder-slug", "Placeholder");
    store.openCreatureThread({
      ...buildCreatureThreadEntry(
        makeSummary({
          slug: "completed-slug",
          workingCount: 1,
          reviewCount: 0,
          activeStages: ["03_master_3d"],
          updatedAt: "2026-12-15T10:00:00.000Z",
        }),
      ),
    });

    store.syncCreaturesFromDaemon([
      makeSummary({
        slug: "placeholder-slug",
        displayName: "Hydrated Creature",
        activeStages: [],
        approvedStagesCount: 12,
        totalStages: 12,
      }),
      makeSummary({
        slug: "completed-slug",
        displayName: "Completed Creature",
        activeStages: [],
        approvedStagesCount: 12,
        totalStages: 12,
        updatedAt: "2026-12-15T10:10:00.000Z",
      }),
    ]);

    const placeholder = useCreatureShellStore.getState().creaturesBySlug["placeholder-slug"];
    expect(placeholder?.summaryLabel).toBe("12/12 approved");
    expect(placeholder?.sidebarStatus).toBe("approved");

    const completed = useCreatureShellStore.getState().creaturesBySlug["completed-slug"];
    expect(completed?.summaryLabel).toBe("12/12 approved");
    expect(completed?.sidebarStatus).toBe("approved");
    expect(completed?.workingCount).toBe(0);
  });

  it("remembers closed tabs in dismissedSlugs and clears dismiss state when explicitly reopened", () => {
    const emberSummary = makeSummary({ slug: "ember-lynx-demo" });
    const frostSummary = makeSummary({ slug: "frost-fang", displayName: "Frost Fang" });

    useCreatureShellStore.getState().syncCreaturesFromDaemon([emberSummary, frostSummary]);
    expect(useCreatureShellStore.getState().orderedSlugs).toEqual([
      "ember-lynx-demo",
      "frost-fang",
    ]);

    useCreatureShellStore.getState().closeCreatureThread("ember-lynx-demo");
    expect(useCreatureShellStore.getState().orderedSlugs).toEqual(["frost-fang"]);
    expect(useCreatureShellStore.getState().dismissedSlugs["ember-lynx-demo"]).toBe(true);

    useCreatureShellStore.getState().syncCreaturesFromDaemon([emberSummary, frostSummary]);
    expect(useCreatureShellStore.getState().orderedSlugs).toEqual(["frost-fang"]);
    expect(useCreatureShellStore.getState().creaturesBySlug["ember-lynx-demo"]).toBeUndefined();

    useCreatureShellStore.getState().openCreatureThread(buildCreatureThreadEntry(emberSummary));
    expect(useCreatureShellStore.getState().dismissedSlugs["ember-lynx-demo"]).toBeUndefined();
    expect(useCreatureShellStore.getState().orderedSlugs).toEqual([
      "ember-lynx-demo",
      "frost-fang",
    ]);

    useCreatureShellStore.getState().closeCreatureThread("frost-fang");
    expect(useCreatureShellStore.getState().dismissedSlugs["frost-fang"]).toBe(true);
    useCreatureShellStore.getState().ensureCreaturePlaceholder("frost-fang", "Frost Fang");
    expect(useCreatureShellStore.getState().dismissedSlugs["frost-fang"]).toBeUndefined();
    expect(useCreatureShellStore.getState().creaturesBySlug["frost-fang"]).toBeDefined();
  });

  it("preserves existing thumbnailUrl when updateSidebarStatus receives omitted or undefined fields", () => {
    const store = useCreatureShellStore.getState();
    store.openCreatureThread(
      buildCreatureThreadEntry(
        makeSummary({
          slug: "ember-lynx-demo",
          thumbnailUrl: "/api/creatures/ember-lynx-demo/files/hero.png",
        }),
      ),
    );
    store.updateSidebarStatus("ember-lynx-demo", {
      summaryLabel: "1 working",
    });
    store.updateSidebarStatus("ember-lynx-demo", {
      thumbnailUrl: undefined,
      summaryLabel: "2 working",
    } as unknown as Parameters<typeof store.updateSidebarStatus>[1]);

    const entry = useCreatureShellStore.getState().creaturesBySlug["ember-lynx-demo"];
    expect(entry?.thumbnailUrl).toBe("/api/creatures/ember-lynx-demo/files/hero.png");
    expect(entry?.summaryLabel).toBe("2 working");
  });

  it("unwraps both wrapped { creature } and top-level HydratedCreature responses", () => {
    const hydrated = {
      manifest: {
        slug: "ember-lynx-demo",
        displayName: "Ember Lynx",
      },
      state: {
        currentStage: "03_master_3d",
      },
      stages: {},
    } as unknown as HydratedCreature;

    expect(unwrapHydratedCreature({ creature: hydrated })).toBe(hydrated);
    expect(unwrapHydratedCreature(hydrated)).toBe(hydrated);
    expect(unwrapHydratedCreature(null)).toBeUndefined();
    expect(unwrapHydratedCreature({ ok: true })).toBeUndefined();
  });

  it("defensively defaults omitted targetVersion, upstreamVersions, and contextPaths on stage.dispatch", () => {
    const normalized = normalizeStageDispatchPayload("ember-lynx-demo", {
      bridgeNonce: "nonce-1",
      stageId: "06_animations",
      subAssetKey: "idle",
      parentVersion: "v001",
    });

    expect(normalized.targetVersion).toBe("v001");
    expect(normalized.upstreamVersions).toEqual({});
    expect(normalized.contextPaths).toEqual({
      manifestPath: `${WILDDECK_WORKSPACE_ROOT}/creatures/ember-lynx-demo/creature.manifest.json`,
      stylePackPath: `${WILDDECK_WORKSPACE_ROOT}/art-style/style-pack.json`,
      stageDir: `${WILDDECK_WORKSPACE_ROOT}/creatures/ember-lynx-demo/stages/06_animations`,
      targetVersionDir: `${WILDDECK_WORKSPACE_ROOT}/creatures/ember-lynx-demo/stages/06_animations/subassets/idle/versions/v001`,
      liveDir: `${WILDDECK_WORKSPACE_ROOT}/creatures/ember-lynx-demo/stages/06_animations/live`,
      parentVersionDir: `${WILDDECK_WORKSPACE_ROOT}/creatures/ember-lynx-demo/stages/06_animations/subassets/idle/versions/v001`,
      upstreamArtifactDirs: {},
    });
  });
});
