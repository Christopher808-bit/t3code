/* oxlint-disable t3code/no-untranslated-copy -- WildDeck thin-shell commands and toast messages stay isolated from upstream locale catalogs. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";

import { toastManager } from "~/components/ui/toast";
import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { readThreadShells } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  CORE_ANIMATIONS,
  CREATURE_STUDIO_START_COMMAND,
  getCreatureStudioBaseUrl,
  getCreatureStudioPort,
  isValidSlug,
  isValidStageId,
  type CreatureArchetype,
  type CreatureSummary,
  type HydratedCreature,
  type ListCreaturesResponse,
  type SeedDemoResponse,
  type SizeTier,
  type StageId,
  type StylePack,
} from "./contract";
import {
  buildCreatureThreadEntry,
  getBoundStageThreadRef,
  useCreatureShellStore,
} from "./creatureShellStore";

export const CREATURE_COMMAND_DESCRIPTION =
  "Open or create a WildDeck Creature Studio tab (/creature [slug|new <slug>|seed-demo|raw <slug>])";
export const CREATURE_PALETTE_TITLE = "Open WildDeck Creature Studio";

export interface DaemonEnsureResult {
  readonly running: boolean;
  readonly port: number;
  readonly baseUrl: string;
  readonly startCommand: string;
  readonly error?: string;
}

export function normalizeCreatureSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function parseCreatureSlashCommand(text: string): { readonly rawArgs: string } | null {
  const trimmed = text.trim();
  if (!/^\/creature(?:\s|$)/i.test(trimmed)) {
    return null;
  }
  return {
    rawArgs: trimmed.slice("/creature".length).trim(),
  };
}

export function isCreatureSlashCommand(text: string): boolean {
  return parseCreatureSlashCommand(text) !== null;
}

async function checkCreatureDaemonHealth(baseUrl = getCreatureStudioBaseUrl()): Promise<boolean> {
  const probe = async (path: string) => {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        signal: AbortSignal.timeout(1_200),
      });
      return res.ok;
    } catch {
      return false;
    }
  };
  if (await probe("/api/health")) return true;
  return probe("/api/creatures");
}

async function fetchPrimaryServerDaemon(
  path: string,
  method: "GET" | "POST",
): Promise<Response | null> {
  try {
    const url = resolvePrimaryEnvironmentHttpUrl(path);
    const bearer = await readDesktopPrimaryBearerToken().catch(() => null);
    const headers: Record<string, string> = {};
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }
    return await fetch(url, {
      method,
      headers,
      credentials: bearer ? "omit" : "include",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    return null;
  }
}

export async function ensureCreatureDaemon(options?: {
  readonly allowServerStart?: boolean;
}): Promise<DaemonEnsureResult> {
  const baseUrl = getCreatureStudioBaseUrl();
  const port = getCreatureStudioPort();

  if (await checkCreatureDaemonHealth(baseUrl)) {
    return {
      running: true,
      port,
      baseUrl,
      startCommand: CREATURE_STUDIO_START_COMMAND,
    };
  }

  if (options?.allowServerStart !== false) {
    const serverRes = await fetchPrimaryServerDaemon("/api/wilddeck/daemon/ensure", "POST");
    if (serverRes) {
      try {
        const body = (await serverRes.json()) as {
          running?: boolean;
          port?: number;
          baseUrl?: string;
          startCommand?: string;
          error?: string;
        };
        if (serverRes.ok && body.running) {
          return {
            running: true,
            port: body.port ?? port,
            baseUrl: body.baseUrl ?? baseUrl,
            startCommand: body.startCommand ?? CREATURE_STUDIO_START_COMMAND,
          };
        }
        return {
          running: false,
          port: body.port ?? port,
          baseUrl: body.baseUrl ?? baseUrl,
          startCommand: body.startCommand ?? CREATURE_STUDIO_START_COMMAND,
          error: body.error ?? `Creature Studio daemon is offline (${serverRes.status}).`,
        };
      } catch {
        // Fall through to offline return below.
      }
    }
  }

  return {
    running: false,
    port,
    baseUrl,
    startCommand: CREATURE_STUDIO_START_COMMAND,
    error: `Creature Studio daemon is not reachable at ${baseUrl}.`,
  };
}

export function unwrapHydratedCreature(raw: unknown): HydratedCreature | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const candidate =
    record.creature && typeof record.creature === "object"
      ? (record.creature as Partial<HydratedCreature>)
      : (record as Partial<HydratedCreature>);
  if (candidate.manifest && candidate.state && candidate.stages) {
    return candidate as HydratedCreature;
  }
  return undefined;
}

export async function fetchCreaturesList(
  baseUrl = getCreatureStudioBaseUrl(),
  options?: { readonly timeoutMs?: number },
): Promise<CreatureSummary[]> {
  const res = await fetch(`${baseUrl}/api/creatures`, {
    signal: AbortSignal.timeout(options?.timeoutMs ?? 4_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to list creatures (${res.status})`);
  }
  const data = (await res.json()) as ListCreaturesResponse;
  return Array.isArray(data.creatures) ? data.creatures : [];
}

async function hydrateAndStoreCreature(
  slug: string,
  baseUrl: string,
  summaryHint?: CreatureSummary,
): Promise<void> {
  const store = useCreatureShellStore.getState();
  const existing = store.creaturesBySlug[slug];
  let summary = summaryHint;
  if (!summary) {
    const creatures = await fetchCreaturesList(baseUrl).catch(() => []);
    summary = creatures.find((item) => item.slug === slug);
  }
  const detailRes = await fetch(`${baseUrl}/api/creatures/${encodeURIComponent(slug)}`, {
    signal: AbortSignal.timeout(4_000),
  }).catch(() => null);
  const hydrated =
    detailRes && detailRes.ok
      ? unwrapHydratedCreature(await detailRes.json().catch(() => null))
      : undefined;

  if (summary) {
    store.openCreatureThread(buildCreatureThreadEntry(summary, hydrated, existing));
    return;
  }
  if (hydrated) {
    const fallbackSummary: CreatureSummary = {
      slug,
      displayName: hydrated.manifest.displayName,
      archetype: hydrated.manifest.archetype,
      sizeTier: hydrated.manifest.sizeTier,
      element: hydrated.manifest.element,
      rarity: hydrated.manifest.rarity,
      currentStage: hydrated.state.currentStage,
      activeStages: hydrated.state.activeStages,
      approvedStagesCount: 0,
      totalStages: 12,
      staleStagesCount: 0,
      updatedAt: hydrated.manifest.createdAt,
      thumbnailUrl: null,
    };
    store.openCreatureThread(buildCreatureThreadEntry(fallbackSummary, hydrated, existing));
    return;
  }

  store.ensureCreaturePlaceholder(slug);
}

async function navigateToCreatureTab(slug: string, router: AnyRouter): Promise<void> {
  useCreatureShellStore.getState().setLauncherOpen(false);
  await router.navigate({
    to: "/creature/$slug",
    params: { slug },
  });
}

export async function openCreatureBySlug(
  rawSlug: string,
  router: AnyRouter,
  options?: { readonly allowOfflineOpen?: boolean },
): Promise<boolean> {
  const slug = normalizeCreatureSlug(rawSlug);
  if (!isValidSlug(slug)) {
    toastManager.add({
      type: "warning",
      title: "Invalid creature slug",
      description: 'Use lowercase letters, numbers, "-" or "_" (e.g. /creature ember-lynx).',
    });
    return false;
  }

  const daemon = await ensureCreatureDaemon();
  if (!daemon.running) {
    useCreatureShellStore.getState().ensureCreaturePlaceholder(slug);
    if (options?.allowOfflineOpen !== false) {
      await navigateToCreatureTab(slug, router);
    }
    return true;
  }

  const creatures = await fetchCreaturesList(daemon.baseUrl).catch(() => null);
  const match = creatures?.find((item) => item.slug === slug);
  if (creatures && !match) {
    toastManager.add({
      type: "warning",
      title: `Creature "${slug}" not found`,
      description: `Run "/creature new ${slug}" or "/creature seed-demo" to create it.`,
    });
    useCreatureShellStore.getState().setLauncherOpen(true);
    return false;
  }

  await hydrateAndStoreCreature(slug, daemon.baseUrl, match);
  await navigateToCreatureTab(slug, router);
  return true;
}

export async function createAndOpenCreature(
  input: {
    readonly slug: string;
    readonly displayName?: string;
    readonly archetype?: CreatureArchetype;
    readonly sizeTier?: SizeTier;
    readonly element?: string;
    readonly rarity?: string;
  },
  router: AnyRouter,
): Promise<boolean> {
  const slug = normalizeCreatureSlug(input.slug);
  if (!isValidSlug(slug)) {
    toastManager.add({
      type: "warning",
      title: "Invalid creature slug",
      description: 'Slug must be 2–64 chars starting with alphanumeric (e.g. "frost-fang").',
    });
    return false;
  }

  const daemon = await ensureCreatureDaemon();
  if (!daemon.running) {
    toastManager.add({
      type: "error",
      title: "Creature Studio daemon is offline",
      description: `Start it with: ${daemon.startCommand}`,
    });
    useCreatureShellStore.getState().ensureCreaturePlaceholder(slug, input.displayName ?? slug);
    await navigateToCreatureTab(slug, router);
    return false;
  }

  const styleRes = await fetch(`${daemon.baseUrl}/api/style-pack`, {
    signal: AbortSignal.timeout(2_500),
  }).catch(() => null);
  const stylePack = styleRes && styleRes.ok ? ((await styleRes.json()) as StylePack) : null;

  let res: Response;
  try {
    res = await fetch(`${daemon.baseUrl}/api/creatures`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        displayName: input.displayName?.trim() || slug,
        archetype: input.archetype ?? "quadruped",
        sizeTier: input.sizeTier ?? "medium",
        element: input.element?.trim() || "Neutral",
        rarity: input.rarity?.trim() || "Common",
        ...(stylePack?.stylePackVersion ? { stylePackVersion: stylePack.stylePackVersion } : {}),
        animations: [...CORE_ANIMATIONS],
      }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: `Failed to reach Creature Studio daemon`,
      description:
        error instanceof Error
          ? error.message
          : `Network or timeout error creating "${slug}" at ${daemon.baseUrl}.`,
    });
    return false;
  }

  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    toastManager.add({
      type: "error",
      title: `Failed to create creature "${slug}"`,
      description: errorText || `HTTP ${res.status}`,
    });
    return false;
  }

  await hydrateAndStoreCreature(slug, daemon.baseUrl);
  await navigateToCreatureTab(slug, router);
  return true;
}

export async function seedAndOpenDemoCreature(router: AnyRouter): Promise<boolean> {
  const daemon = await ensureCreatureDaemon();
  if (!daemon.running) {
    toastManager.add({
      type: "error",
      title: "Creature Studio daemon is offline",
      description: `Start it with: ${daemon.startCommand}`,
    });
    useCreatureShellStore
      .getState()
      .ensureCreaturePlaceholder("ember-lynx-demo", "Ember Lynx Demo");
    await navigateToCreatureTab("ember-lynx-demo", router);
    return false;
  }

  let res: Response;
  let seeded: SeedDemoResponse;
  try {
    res = await fetch(`${daemon.baseUrl}/api/creatures/seed-demo`, {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      toastManager.add({
        type: "error",
        title: "Failed to seed demo creature",
        description: `HTTP ${res.status}`,
      });
      return false;
    }
    seeded = (await res.json()) as SeedDemoResponse;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Failed to reach Creature Studio daemon",
      description:
        error instanceof Error
          ? error.message
          : `Network or timeout error seeding demo creature at ${daemon.baseUrl}.`,
    });
    return false;
  }

  const slug =
    (typeof seeded.slug === "string" && seeded.slug.trim()) ||
    (typeof seeded.creature?.manifest?.slug === "string" && seeded.creature.manifest.slug.trim()) ||
    "ember-lynx-demo";
  await hydrateAndStoreCreature(slug, daemon.baseUrl);
  await navigateToCreatureTab(slug, router);
  return true;
}

export async function openRawStageThread(
  rawSlug: string,
  stageId: StageId | undefined,
  router: AnyRouter,
  subAssetKey?: string,
  fallbackThreadId?: string | null,
): Promise<boolean> {
  const slug = normalizeCreatureSlug(rawSlug);
  const bound = getBoundStageThreadRef(slug, stageId, subAssetKey);
  if (bound) {
    useCreatureShellStore.getState().setLauncherOpen(false);
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(bound.environmentId, bound.threadId)),
    });
    return true;
  }

  let candidateThreadId = fallbackThreadId ?? null;
  if (!candidateThreadId) {
    const baseUrl = getCreatureStudioBaseUrl();
    const detailRes = await fetch(`${baseUrl}/api/creatures/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(2_500),
    }).catch(() => null);
    if (detailRes?.ok) {
      const hydrated = unwrapHydratedCreature(await detailRes.json().catch(() => null));
      if (hydrated) {
        const resolvedStage = stageId ?? hydrated.state.currentStage;
        candidateThreadId = hydrated.state.stages[resolvedStage]?.threadId ?? null;
      }
    }
  }

  if (candidateThreadId) {
    const shellMatch = readThreadShells().find((thread) => thread.id === candidateThreadId);
    const environmentId = shellMatch?.environmentId ?? readPrimaryEnvironmentId();
    if (environmentId) {
      useCreatureShellStore.getState().setLauncherOpen(false);
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(environmentId, candidateThreadId as ThreadId),
        ),
      });
      return true;
    }
  }

  toastManager.add({
    type: "info",
    title: "No specialist thread bound yet",
    description: stageId
      ? `Stage ${stageId} on "${slug}" has not spawned a specialist thread yet.`
      : `Creature "${slug}" has no active specialist thread yet.`,
  });
  return false;
}

export async function executeCreatureSlashCommand(
  rawArgs: string,
  router: AnyRouter,
): Promise<void> {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    useCreatureShellStore.getState().setLauncherOpen(true);
    return;
  }

  const [first, second, third] = tokens;
  if (first === "seed-demo") {
    await seedAndOpenDemoCreature(router);
    return;
  }
  if (first === "new" && second) {
    await createAndOpenCreature({ slug: second, displayName: second }, router);
    return;
  }
  if (first === "raw" && second) {
    const stageArg = third && isValidStageId(third) ? third : undefined;
    await openRawStageThread(second, stageArg, router);
    return;
  }
  await openCreatureBySlug(first!, router);
}
