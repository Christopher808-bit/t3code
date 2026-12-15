/* oxlint-disable t3code/no-untranslated-copy -- WildDeck launcher dialog keeps English labels isolated from upstream locale catalogs. */
import { useRouter } from "@tanstack/react-router";
import { BoxIcon, PlusIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import {
  CREATURE_ARCHETYPES,
  CREATURE_STUDIO_START_COMMAND,
  SIZE_TIERS,
  SIZE_TIER_STUDS,
  type CreatureArchetype,
  type CreatureSummary,
  type SizeTier,
} from "./contract";
import {
  createAndOpenCreature,
  ensureCreatureDaemon,
  fetchCreaturesList,
  normalizeCreatureSlug,
  openCreatureBySlug,
  seedAndOpenDemoCreature,
} from "./creatureCommandHandler";
import { useCreatureShellStore } from "./creatureShellStore";

interface LauncherProbeResult {
  readonly daemonOnline: boolean;
  readonly daemonError: string | null;
  readonly creatures: CreatureSummary[];
  readonly listError: string | null;
}

async function loadLauncherCreatures(): Promise<LauncherProbeResult> {
  const daemon = await ensureCreatureDaemon();
  if (!daemon.running) {
    return {
      daemonOnline: false,
      daemonError: daemon.error ?? "Creature Studio daemon is offline.",
      creatures: [],
      listError: null,
    };
  }

  try {
    const list = await fetchCreaturesList(daemon.baseUrl);
    useCreatureShellStore.getState().syncCreaturesFromDaemon(list);
    return {
      daemonOnline: true,
      daemonError: null,
      creatures: list,
      listError: null,
    };
  } catch (error) {
    return {
      daemonOnline: true,
      daemonError: null,
      creatures: [],
      listError:
        error instanceof Error
          ? error.message
          : `Failed to load creatures from ${daemon.baseUrl}/api/creatures.`,
    };
  }
}

export function CreatureLauncherDialog() {
  const router = useRouter();
  const open = useCreatureShellStore((state) => state.launcherOpen);
  const setLauncherOpen = useCreatureShellStore((state) => state.setLauncherOpen);

  const [loading, setLoading] = useState(false);
  const [daemonOnline, setDaemonOnline] = useState<boolean | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [creatures, setCreatures] = useState<CreatureSummary[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [slugInput, setSlugInput] = useState("");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [archetype, setArchetype] = useState<CreatureArchetype>("quadruped");
  const [sizeTier, setSizeTier] = useState<SizeTier>("medium");
  const [element, setElement] = useState("Fire");
  const [submitting, setSubmitting] = useState(false);

  const runDaemonProbe = (isCancelled: () => boolean = () => false) => {
    setLoading(true);
    setDaemonError(null);
    setListError(null);
    return loadLauncherCreatures()
      .then((result) => {
        if (isCancelled()) return;
        setDaemonOnline(result.daemonOnline);
        setDaemonError(result.daemonError);
        setCreatures(result.creatures);
        setListError(result.listError);
      })
      .catch((error: unknown) => {
        if (isCancelled()) return;
        setCreatures([]);
        setListError(
          error instanceof Error ? error.message : "Failed to query Creature Studio daemon.",
        );
      })
      .finally(() => {
        if (!isCancelled()) setLoading(false);
      });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads creature list from local Creature Studio daemon whenever the launcher dialog opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve()
      .then(async () => {
        if (cancelled) return;
        setLoading(true);
        setDaemonError(null);
        setListError(null);
        const result = await loadLauncherCreatures();
        if (cancelled) return;
        setDaemonOnline(result.daemonOnline);
        setDaemonError(result.daemonError);
        setCreatures(result.creatures);
        setListError(result.listError);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCreatures([]);
        setListError(
          error instanceof Error ? error.message : "Failed to query Creature Studio daemon.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleCreate = (event: React.FormEvent) => {
    event.preventDefault();
    const slugCandidate = slugInput.trim() || displayNameInput.trim();
    const resolvedSlug = normalizeCreatureSlug(slugCandidate);
    if (!resolvedSlug) return;
    setSubmitting(true);
    void createAndOpenCreature(
      {
        slug: resolvedSlug,
        displayName: displayNameInput.trim() || resolvedSlug,
        archetype,
        sizeTier,
        element,
        rarity: "Rare",
      },
      router,
    )
      .then((created) => {
        if (created) {
          setSlugInput("");
          setDisplayNameInput("");
        }
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: `Failed to create creature "${resolvedSlug}"`,
          description:
            error instanceof Error ? error.message : "Unexpected error creating creature.",
        });
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const handleSeedDemo = () => {
    setSubmitting(true);
    void seedAndOpenDemoCreature(router)
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Failed to seed demo creature",
          description:
            error instanceof Error ? error.message : "Unexpected error seeding demo creature.",
        });
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  return (
    <Dialog open={open} onOpenChange={setLauncherOpen}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BoxIcon className="size-4 text-primary" />
              <DialogTitle>WildDeck Creature Studio</DialogTitle>
            </div>
            {daemonOnline === true ? (
              <Badge size="sm" variant="success">
                Daemon Online
              </Badge>
            ) : daemonOnline === false ? (
              <Badge size="sm" variant="error">
                Daemon Offline
              </Badge>
            ) : null}
          </div>
          <DialogDescription>
            Open an existing creature workspace tab, seed the demo creature, or create a new slug.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {daemonOnline === false ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/8 p-3 text-xs">
                <div className="font-medium text-foreground">
                  {daemonError ?? "Creature Studio daemon is not running on port 4317."}
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-2xs text-muted-foreground">
                  <TerminalIcon className="size-3.5 shrink-0" />
                  <code className="truncate font-mono select-all">
                    {CREATURE_STUDIO_START_COMMAND}
                  </code>
                </div>
                <div className="mt-2 flex justify-end">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void runDaemonProbe()}
                  >
                    <RefreshCwIcon className={loading ? "size-3 animate-spin" : "size-3"} />
                    <span>Retry</span>
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  Existing Creatures ({creatures.length})
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={loading}
                    onClick={() => void runDaemonProbe()}
                  >
                    <RefreshCwIcon className={loading ? "size-3 animate-spin" : "size-3"} />
                    <span>Refresh</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={submitting}
                    onClick={() => void handleSeedDemo()}
                  >
                    <span>Seed Demo</span>
                  </Button>
                </div>
              </div>

              {loading ? (
                <div className="rounded-md border border-border p-4 text-center text-xs text-muted-foreground">
                  Loading creatures from WildDeck Creature Studio…
                </div>
              ) : listError ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/30 bg-destructive/8 p-3 text-xs text-destructive"
                >
                  <div className="font-medium">Failed to load existing creatures</div>
                  <div className="mt-1 text-2xs text-foreground/80">{listError}</div>
                </div>
              ) : creatures.length === 0 ? (
                <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No creatures found yet. Click <strong>Seed Demo</strong> or create a new creature
                  below.
                </div>
              ) : (
                <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pr-1">
                  {creatures.map((creature) => (
                    <button
                      key={creature.slug}
                      type="button"
                      onClick={() =>
                        void openCreatureBySlug(creature.slug, router).catch((error: unknown) => {
                          toastManager.add({
                            type: "error",
                            title: `Failed to open creature "${creature.slug}"`,
                            description:
                              error instanceof Error
                                ? error.message
                                : "Unexpected error opening creature.",
                          });
                        })
                      }
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-accent/50"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground">
                          {creature.displayName}
                        </div>
                        <div className="truncate font-mono text-3xs text-muted-foreground">
                          {creature.slug} · {creature.archetype} · {creature.sizeTier}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge size="sm" variant="secondary">
                          {creature.currentStage}
                        </Badge>
                        <span className="text-3xs text-muted-foreground">
                          {creature.approvedStagesCount}/{creature.totalStages}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <form
              onSubmit={(event) => void handleCreate(event)}
              className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3"
            >
              <div className="text-xs font-medium text-foreground">Create New Creature</div>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  size="sm"
                  placeholder="slug (e.g. frost-fang)"
                  value={slugInput}
                  onChange={(event) => setSlugInput(event.target.value)}
                />
                <Input
                  size="sm"
                  placeholder="Display Name (e.g. Frost Fang)"
                  value={displayNameInput}
                  onChange={(event) => setDisplayNameInput(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  aria-label="Creature archetype"
                  value={archetype}
                  onChange={(event) => setArchetype(event.target.value as CreatureArchetype)}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none"
                >
                  {CREATURE_ARCHETYPES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Creature size tier"
                  value={sizeTier}
                  onChange={(event) => setSizeTier(event.target.value as SizeTier)}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none"
                >
                  {SIZE_TIERS.map((value) => (
                    <option key={value} value={value}>
                      {value} ({SIZE_TIER_STUDS[value].min}-{SIZE_TIER_STUDS[value].max} studs)
                    </option>
                  ))}
                </select>
                <Input
                  size="sm"
                  placeholder="Element"
                  value={element}
                  onChange={(event) => setElement(event.target.value)}
                />
              </div>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  type="submit"
                  disabled={submitting || !(slugInput.trim() || displayNameInput.trim())}
                >
                  <PlusIcon className="size-3.5" />
                  <span>Create & Open</span>
                </Button>
              </div>
            </form>
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setLauncherOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
