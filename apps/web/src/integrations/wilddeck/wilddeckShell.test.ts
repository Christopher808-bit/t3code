import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  CANONICAL_STAGE_IDS,
  STAGE_DEPENDENCIES,
  STAGE_MODEL_MATRIX,
  deriveMultiTrackSidebarStatus,
  type StageId,
  type StageState,
} from "./contract";
import { isCreatureSlashCommand, parseCreatureSlashCommand } from "./creatureCommandHandler";
import {
  getBoundStageThreadRef,
  getBoundStageThreadsIdMap,
  useCreatureShellStore,
} from "./creatureShellStore";

function makeStages(
  overrides: Partial<Record<StageId, StageState["status"]>> = {},
): Record<StageId, Pick<StageState, "status">> {
  const result = {} as Record<StageId, Pick<StageState, "status">>;
  for (const stageId of CANONICAL_STAGE_IDS) {
    result[stageId] = { status: overrides[stageId] ?? "pending" };
  }
  return result;
}

describe("WildDeck thin shell", () => {
  beforeEach(() => {
    const slugs = useCreatureShellStore.getState().orderedSlugs.slice();
    for (const slug of slugs) {
      useCreatureShellStore.getState().closeCreatureThread(slug);
    }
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
});
