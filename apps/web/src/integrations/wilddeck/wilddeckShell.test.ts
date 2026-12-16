import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CANONICAL_STAGE_IDS,
  STAGE_DEPENDENCIES,
  STAGE_MODEL_MATRIX,
  WILDDECK_WORKSPACE_ROOT,
  deriveMultiTrackSidebarStatus,
  type CreatureSummary,
  type HydratedCreature,
  type PipelineModelsConfig,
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
import {
  buildSmallContextStagePrompt,
  buildTurnUsagePayload,
  extractProjectionTurnTokenUsage,
  fetchModelRouting,
  normalizeStageDispatchPayload,
  resolveModelSelectionFromProviders,
  resolveStageModelRoute,
  wildDeckStageDispatcher,
} from "./stageDispatcher";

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

  it("routes stages 00-09 to codex gpt-6.3-astra high and stages 10a-10b to antigravity gemini-4-neon high", () => {
    expect(CANONICAL_STAGE_IDS).toHaveLength(12);
    const codexStages: StageId[] = [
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
    ];
    for (const stageId of codexStages) {
      const route = STAGE_MODEL_MATRIX[stageId];
      expect(route.provider).toBe("codex");
      expect(route.model).toBe("gpt-6.3-astra");
      expect(route.label).toBe("GPT 6.3 Astra · High");
      expect(route.options).toEqual({ reasoningEffort: "high" });
    }

    const antigravityStages: StageId[] = ["10a_roblox_staging", "10b_roblox_main"];
    for (const stageId of antigravityStages) {
      const route = STAGE_MODEL_MATRIX[stageId];
      expect(route.provider).toBe("antigravity");
      expect(route.model).toBe("gemini-4-neon");
      expect(route.label).toBe("Gemini 4 Neon · High");
      expect(route.options).toEqual({ thought_level: "high" });
    }

    expect(STAGE_DEPENDENCIES["07_vfx_sfx"]).toEqual(["01_concept"]);
    expect(STAGE_DEPENDENCIES["08_card_art"]).toEqual(["05_rig"]);
  });

  it("maps ModelSelection options dynamically across codex, antigravity, and claudeAgent providers", () => {
    const providers = [
      {
        driver: "codex",
        instanceId: ProviderInstanceId.make("codex"),
        enabled: true,
      },
      {
        driver: "antigravity",
        instanceId: ProviderInstanceId.make("acpRegistry_antigravity"),
        enabled: true,
      },
      {
        driver: "claudeAgent",
        instanceId: ProviderInstanceId.make("claudeAgent"),
        enabled: true,
      },
    ];

    const codexSelection = resolveModelSelectionFromProviders(
      providers,
      STAGE_MODEL_MATRIX["03_master_3d"],
    );
    expect(codexSelection).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.3-astra",
      options: [{ id: "reasoningEffort", value: "high" }],
    });

    const antigravitySelection = resolveModelSelectionFromProviders(
      providers,
      STAGE_MODEL_MATRIX["10a_roblox_staging"],
    );
    expect(antigravitySelection).toEqual({
      instanceId: ProviderInstanceId.make("acpRegistry_antigravity"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    });

    const claudeSelection = resolveModelSelectionFromProviders(providers, {
      provider: "claudeAgent",
      model: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      options: { effort: "high" },
      requiredTools: ["blender-5.3.1"],
    });
    expect(claudeSelection).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    });

    const fallbackSelection = resolveModelSelectionFromProviders(
      [],
      STAGE_MODEL_MATRIX["10b_roblox_main"],
    );
    expect(fallbackSelection).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    });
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

  it("includes MANDATORY STEP 0 PREFLIGHT for 10a_roblox_staging and 10b_roblox_main prompts only", () => {
    const stagingPrompt = buildSmallContextStagePrompt(
      "ember-lynx-demo",
      {
        bridgeNonce: "nonce-10a",
        stageId: "10a_roblox_staging",
        targetVersion: "v001",
      },
      STAGE_MODEL_MATRIX["10a_roblox_staging"],
      null,
    );
    expect(stagingPrompt).toContain("MANDATORY STEP 0 PREFLIGHT");
    expect(stagingPrompt).toContain("list_roblox_studios");
    expect(stagingPrompt).toContain(
      "Open WildDeck_CreatureSandbox in Roblox Studio first, then re-run this stage.",
    );
    expect(stagingPrompt).toContain("antigravity / gemini-4-neon (thought_level=high)");

    const mainPrompt = buildSmallContextStagePrompt(
      "ember-lynx-demo",
      {
        bridgeNonce: "nonce-10b",
        stageId: "10b_roblox_main",
        targetVersion: "v001",
      },
      STAGE_MODEL_MATRIX["10b_roblox_main"],
      null,
    );
    expect(mainPrompt).toContain("MANDATORY STEP 0 PREFLIGHT");
    expect(mainPrompt).toContain("list_roblox_studios");

    const sculptPrompt = buildSmallContextStagePrompt(
      "ember-lynx-demo",
      {
        bridgeNonce: "nonce-03",
        stageId: "03_master_3d",
        targetVersion: "v001",
      },
      STAGE_MODEL_MATRIX["03_master_3d"],
      null,
    );
    expect(sculptPrompt).not.toContain("MANDATORY STEP 0 PREFLIGHT");
    expect(sculptPrompt).toContain("codex / gpt-6.3-astra (reasoningEffort=high)");
  });

  it("stops a stage cleanly, suppressing duplicate statusText when daemon /stop succeeds and falling back when unreachable", async () => {
    const hydratedStub = {
      manifest: {
        slug: "ember-lynx-demo",
        displayName: "Ember Lynx",
        createdAt: "2026-12-16T00:00:00.000Z",
      },
      state: {
        currentStage: "10a_roblox_staging",
        stages: makeStages({ "10a_roblox_staging": "ready" }),
      },
      stages: {},
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, creature: hydratedStub }), { status: 200 }),
      )
      .mockRejectedValueOnce(new Error("daemon offline"))
      .mockRejectedValueOnce(new Error("daemon offline"));
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const unsubscribe = wildDeckStageDispatcher.subscribeCreatureEvents(
      "ember-lynx-demo",
      (event) => {
        events.push({
          type: event.type,
          payload: event.payload as unknown as Record<string, unknown>,
        });
      },
    );

    try {
      await wildDeckStageDispatcher.stopStage(
        "ember-lynx-demo",
        {
          stageId: "10a_roblox_staging",
          reason: "user_stop",
        },
        "http://localhost:4317",
      );

      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe("stage.chat.event");
      expect(events[0]?.payload.eventKind).toBe("status");
      expect(events[0]?.payload.status).toBe("stopped");
      expect(events[0]?.payload.statusText).toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledWith(
        "http://localhost:4317/api/creatures/ember-lynx-demo/stages/10a_roblox_staging/stop",
        expect.objectContaining({
          method: "POST",
        }),
      );

      await wildDeckStageDispatcher.stopStage(
        "ember-lynx-demo",
        {
          stageId: "10a_roblox_staging",
          reason: "user_stop",
        },
        "http://localhost:4317",
      );

      expect(events).toHaveLength(2);
      expect(events[1]?.payload.eventKind).toBe("status");
      expect(events[1]?.payload.status).toBe("stopped");
      expect(events[1]?.payload.statusText).toBe("Stopped by user");
    } finally {
      unsubscribe();
      fetchSpy.mockRestore();
    }
  });

  it("loads live model routing overrides via fetchModelRouting with graceful fallback", async () => {
    const stages = {} as PipelineModelsConfig["stages"];
    for (const sid of CANONICAL_STAGE_IDS) {
      stages[sid] = {
        provider: STAGE_MODEL_MATRIX[sid].provider,
        model: STAGE_MODEL_MATRIX[sid].model,
        options: {
          ...(STAGE_MODEL_MATRIX[sid].options.reasoningEffort
            ? { reasoningEffort: STAGE_MODEL_MATRIX[sid].options.reasoningEffort }
            : {}),
          ...(STAGE_MODEL_MATRIX[sid].options.thought_level
            ? { thought_level: STAGE_MODEL_MATRIX[sid].options.thought_level }
            : {}),
        },
      };
    }
    stages["03_master_3d"] = {
      provider: "claudeAgent",
      model: "claude-opus-5-5",
      options: { effort: "high" },
    };

    const config: PipelineModelsConfig = {
      schemaVersion: 1,
      updatedAt: "2026-12-16T00:00:00.000Z",
      modelCatalog: [
        {
          provider: "claudeAgent",
          model: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          optionKey: "effort",
          optionValues: ["low", "medium", "high", "xhigh", "max", "ultrathink"],
          defaultOptionValue: "high",
          pricingPer1M: { input: 5.0, cachedInput: 0.5, output: 25.0 },
        },
      ],
      toolUnitCosts: { nanoBananaImageUsd: 0.04, elevenLabsSfxUsd: 0.02 },
      stages,
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(config), { status: 200 }))
      .mockRejectedValueOnce(new Error("offline"));

    try {
      const loaded = await fetchModelRouting("http://localhost:4317");
      expect(loaded?.stages["03_master_3d"]?.model).toBe("claude-opus-5-5");

      const liveRoute = resolveStageModelRoute("03_master_3d", loaded);
      expect(liveRoute.provider).toBe("claudeAgent");
      expect(liveRoute.model).toBe("claude-opus-5-5");
      expect(liveRoute.label).toBe("Claude Opus 5.5");
      expect(liveRoute.options).toEqual({ effort: "high" });

      const offlineLoaded = await fetchModelRouting("http://localhost:4317");
      expect(offlineLoaded).toBeNull();
      const fallbackRoute = resolveStageModelRoute("03_master_3d", offlineLoaded);
      expect(fallbackRoute.provider).toBe("codex");
      expect(fallbackRoute.model).toBe("gpt-6.3-astra");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("builds stable dedupe usage payloads for streamed T3 turn token usage", () => {
    const payload = buildTurnUsagePayload({
      creatureSlug: "ember-lynx-demo",
      stageId: "03_master_3d",
      versionId: "v002",
      subAssetKey: "idle",
      threadId: "thread-abc",
      activeRunId: "run-42",
      provider: "claudeAgent",
      model: "claude-opus-5-5",
      effortOrThought: "ultrathink",
      tokenUsage: {
        usedTokens: 12_500,
        inputTokens: 10_000,
        cachedInputTokens: 4_000,
        outputTokens: 2_500,
        reasoningOutputTokens: 800,
        updatedAt: "2026-12-16T00:10:00.000Z",
      },
    });

    expect(payload).toEqual({
      id: "run:thread-abc:run-42",
      ts: "2026-12-16T00:10:00.000Z",
      creatureSlug: "ember-lynx-demo",
      stageId: "03_master_3d",
      versionId: "v002",
      subAssetKey: "idle",
      threadId: "thread-abc",
      provider: "claudeAgent",
      model: "claude-opus-5-5",
      effortOrThought: "ultrathink",
      source: "t3_turn",
      inputTokens: 10_000,
      cachedInputTokens: 4_000,
      outputTokens: 2_500,
      reasoningOutputTokens: 800,
      totalTokens: 12_500,
    });

    const sessionFallback = buildTurnUsagePayload({
      creatureSlug: "ember-lynx-demo",
      stageId: "10a_roblox_staging",
      versionId: null,
      threadId: "thread-xyz",
      activeRunId: null,
      provider: "antigravity",
      model: "gemini-4-neon",
      tokenUsage: {
        usedTokens: 5_000,
        updatedAt: "2026-12-16T00:15:00.000Z",
      },
    });
    expect(sessionFallback.id).toBe("run:thread-xyz:session");
    expect(sessionFallback.inputTokens).toBe(5_000);
    expect(sessionFallback.cachedInputTokens).toBe(0);
    expect(sessionFallback.outputTokens).toBe(0);
    expect(sessionFallback.reasoningOutputTokens).toBe(0);
    expect(sessionFallback.totalTokens).toBe(5_000);
  });

  it("scopes extractProjectionTurnTokenUsage to activeRunId without leaking prior run usage", () => {
    const projection = {
      thread: {
        id: "thread-1",
        activeProviderThreadId: "pt-1",
      },
      runs: [
        { id: "run-1", status: "completed" },
        { id: "run-2", status: "running" },
      ],
      attempts: [{ id: "attempt-1", runId: "run-1" }],
      providerThreads: [
        {
          id: "pt-1",
          updatedAt: "2026-12-16T00:10:00.000Z",
          contextUsage: {
            usedTokens: 9_999,
            inputTokens: 9_000,
            cachedInputTokens: 1_000,
            outputTokens: 999,
            reasoningOutputTokens: 100,
          },
        },
      ],
      providerTurns: [
        {
          id: "turn-1",
          providerThreadId: "pt-1",
          runAttemptId: "attempt-1",
          startedAt: "2026-12-16T00:01:00.000Z",
          completedAt: "2026-12-16T00:02:00.000Z",
          tokenUsage: {
            usedTokens: 9_999,
            inputTokens: 9_000,
            cachedInputTokens: 1_000,
            outputTokens: 999,
            reasoningOutputTokens: 100,
            updatedAt: "2026-12-16T00:02:00.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 9_000,
            cachedInputTokens: 1_000,
            outputTokens: 999,
            reasoningTokens: 100,
          },
        },
      ],
      contextTransfers: [],
      updatedAt: "2026-12-16T00:10:00.000Z",
    } as unknown as Parameters<typeof extractProjectionTurnTokenUsage>[0];

    expect(extractProjectionTurnTokenUsage(projection, "run-2")).toBeNull();
    expect(extractProjectionTurnTokenUsage(projection, "run-1")).toEqual({
      usedTokens: 9_999,
      inputTokens: 9_000,
      cachedInputTokens: 1_000,
      outputTokens: 999,
      reasoningOutputTokens: 100,
      updatedAt: "2026-12-16T00:02:00.000Z",
    });
  });

  it("sums multi-native-turn turnTokenUsage within one activeRunId and prefers it over tokenUsage", () => {
    const projection = {
      thread: {
        id: "thread-1",
        activeProviderThreadId: "pt-1",
      },
      runs: [{ id: "run-2", status: "completed" }],
      attempts: [{ id: "attempt-2", runId: "run-2" }],
      providerThreads: [
        {
          id: "pt-1",
          updatedAt: "2026-12-16T00:20:00.000Z",
          contextUsage: null,
        },
      ],
      providerTurns: [
        {
          id: "turn-2a",
          providerThreadId: "pt-1",
          runAttemptId: "attempt-2",
          startedAt: "2026-12-16T00:11:00.000Z",
          completedAt: "2026-12-16T00:12:00.000Z",
          tokenUsage: {
            usedTokens: 50_000,
            inputTokens: 48_000,
            outputTokens: 2_000,
            updatedAt: "2026-12-16T00:12:00.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 1_200,
            cachedInputTokens: 400,
            outputTokens: 300,
            reasoningTokens: 50,
          },
        },
        {
          id: "turn-2b-unavailable",
          providerThreadId: "pt-1",
          runAttemptId: "attempt-2",
          startedAt: "2026-12-16T00:12:30.000Z",
          completedAt: "2026-12-16T00:12:40.000Z",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "unavailable",
            hasSubagents: false,
            inputTokens: 9_999,
            outputTokens: 9_999,
          },
        },
        {
          id: "turn-2c",
          providerThreadId: "pt-1",
          runAttemptId: "attempt-2",
          startedAt: "2026-12-16T00:13:00.000Z",
          completedAt: "2026-12-16T00:14:00.000Z",
          tokenUsage: {
            usedTokens: 60_000,
            inputTokens: 57_000,
            outputTokens: 3_000,
            updatedAt: "2026-12-16T00:14:00.000Z",
          },
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "partial",
            hasSubagents: false,
            inputTokens: 2_000,
            cachedInputTokens: 600,
            outputTokens: 500,
            reasoningTokens: 120,
          },
        },
      ],
      contextTransfers: [],
      updatedAt: "2026-12-16T00:20:00.000Z",
    } as unknown as Parameters<typeof extractProjectionTurnTokenUsage>[0];

    expect(extractProjectionTurnTokenUsage(projection, "run-2")).toEqual({
      usedTokens: 4_000,
      inputTokens: 3_200,
      cachedInputTokens: 1_000,
      outputTokens: 800,
      reasoningOutputTokens: 170,
      updatedAt: "2026-12-16T00:14:00.000Z",
    });
  });
});
