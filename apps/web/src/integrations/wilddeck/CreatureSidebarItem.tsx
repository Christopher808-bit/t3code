/* oxlint-disable t3code/no-untranslated-copy -- WildDeck sidebar labels and tooltips are English-only domain strings. */
import { useMatches, useNavigate } from "@tanstack/react-router";
import { BoxIcon, PlusIcon, XIcon } from "lucide-react";
import { memo, useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useSidebarMobile } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import { getCreatureStudioBaseUrl, type SidebarStatus } from "./contract";
import { fetchCreaturesList } from "./creatureCommandHandler";
import { type CreatureThreadEntry, useCreatureShellStore } from "./creatureShellStore";

const STARTUP_PROBE_TIMEOUT_MS = 2_000;
const FOCUS_REFRESH_COOLDOWN_MS = 15_000;
let startupProbeDispatched = false;
let lastDaemonSyncAt = 0;
let syncInFlight: Promise<void> | null = null;

function syncCreaturesSilently(): Promise<void> {
  if (syncInFlight) return syncInFlight;
  lastDaemonSyncAt = Date.now();
  syncInFlight = fetchCreaturesList(getCreatureStudioBaseUrl(), {
    timeoutMs: STARTUP_PROBE_TIMEOUT_MS,
  })
    .then((list) => {
      useCreatureShellStore.getState().syncCreaturesFromDaemon(list);
    })
    .catch(() => {
      // Fail silently when the Creature Studio daemon is offline or unreachable.
    })
    .finally(() => {
      syncInFlight = null;
    });
  return syncInFlight;
}

interface CreatureSidebarItemProps {
  readonly entry: CreatureThreadEntry;
  readonly daemonBaseUrl: string;
  readonly isActive: boolean;
  readonly onSelect: (slug: string) => void;
  readonly onClose: (slug: string) => void;
}

const STATUS_STYLE: Record<SidebarStatus, { label: string; dotClass: string }> = {
  working: {
    label: "Working",
    dotClass: "bg-info ring-2 ring-info/40",
  },
  "needs-review": {
    label: "Needs Review",
    dotClass: "bg-warning",
  },
  approved: {
    label: "Approved",
    dotClass: "bg-success",
  },
  error: {
    label: "Needs Attention",
    dotClass: "bg-destructive",
  },
};

function resolveThumbnailSrc(daemonBaseUrl: string, thumbnailUrl: string | null): string | null {
  if (!thumbnailUrl) return null;
  if (thumbnailUrl.startsWith("http://") || thumbnailUrl.startsWith("https://")) {
    return thumbnailUrl;
  }
  return `${daemonBaseUrl}${thumbnailUrl.startsWith("/") ? "" : "/"}${thumbnailUrl}`;
}

const CreatureSidebarItem = memo(function CreatureSidebarItem({
  entry,
  daemonBaseUrl,
  isActive,
  onSelect,
  onClose,
}: CreatureSidebarItemProps) {
  const statusInfo = STATUS_STYLE[entry.sidebarStatus] ?? STATUS_STYLE["needs-review"];
  const thumbSrc = resolveThumbnailSrc(daemonBaseUrl, entry.thumbnailUrl);
  const [failedThumbSrc, setFailedThumbSrc] = useState<string | null>(null);
  const showThumb = Boolean(thumbSrc) && failedThumbSrc !== thumbSrc;

  return (
    <div
      className={cn(
        "group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 transition-colors",
        isActive
          ? "bg-sidebar-row-active text-sidebar-foreground"
          : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => onSelect(entry.creatureSlug)}
              data-testid={`creature-sidebar-item-${entry.creatureSlug}`}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none"
            />
          }
        >
          <div className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded border border-sidebar-border bg-muted/60 text-2xs font-semibold">
            {showThumb && thumbSrc ? (
              <img
                src={thumbSrc}
                alt={entry.displayName}
                onError={() => setFailedThumbSrc(thumbSrc)}
                className="size-full object-cover"
              />
            ) : (
              <BoxIcon className="size-4 text-muted-foreground" />
            )}
            <span
              aria-label={statusInfo.label}
              className={cn(
                "absolute right-0.5 bottom-0.5 size-2 rounded-full ring-1 ring-sidebar",
                statusInfo.dotClass,
              )}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="truncate text-xs font-medium">{entry.displayName}</span>
              <div className="flex shrink-0 items-center gap-1">
                <Badge size="sm" variant="outline">
                  3D
                </Badge>
                <span className="rounded bg-muted px-1 py-0.5 font-mono text-3xs text-muted-foreground">
                  {entry.activeVersion ?? "none"}
                </span>
              </div>
            </div>

            <div className="mt-0.5 flex items-center justify-between gap-1.5 text-3xs text-muted-foreground">
              <span className="truncate font-medium text-foreground/75">{entry.summaryLabel}</span>
              <div className="flex shrink-0 items-center gap-1">
                <span className="rounded bg-muted/80 px-1 py-px font-mono text-4xs text-muted-foreground">
                  {entry.currentStage}
                </span>
                {entry.stale ? (
                  <Badge size="sm" variant="warning">
                    {entry.staleStageCount > 1 ? `${entry.staleStageCount} stale` : "stale"}
                  </Badge>
                ) : null}
              </div>
            </div>
          </div>
        </TooltipTrigger>
        <TooltipPopup side="right">
          {`${entry.displayName} (${entry.creatureSlug}) · ${statusInfo.label} · ${entry.summaryLabel}`}
        </TooltipPopup>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Close ${entry.displayName} tab`}
              onClick={(event) => {
                event.stopPropagation();
                onClose(entry.creatureSlug);
              }}
              className="hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground group-hover:flex"
            />
          }
        >
          <XIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup side="right">Close creature tab</TooltipPopup>
      </Tooltip>
    </div>
  );
});

export function CreatureSidebarSection() {
  const orderedSlugs = useCreatureShellStore((state) => state.orderedSlugs);
  const creaturesBySlug = useCreatureShellStore((state) => state.creaturesBySlug);
  const closeCreatureThread = useCreatureShellStore((state) => state.closeCreatureThread);
  const setLauncherOpen = useCreatureShellStore((state) => state.setLauncherOpen);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();

  const activeCreatureSlug = useMatches({
    select: (matches) => {
      for (const match of matches) {
        if (match.routeId === "/_chat/creature/$slug") {
          return (match.params as { slug?: string }).slug ?? null;
        }
      }
      return null;
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs sidebar creature list with local Creature Studio daemon on startup and throttled window focus
  useEffect(() => {
    if (!startupProbeDispatched) {
      startupProbeDispatched = true;
      void syncCreaturesSilently();
    }

    const handleWindowFocus = () => {
      if (Date.now() - lastDaemonSyncAt < FOCUS_REFRESH_COOLDOWN_MS) {
        return;
      }
      void syncCreaturesSilently();
    };

    window.addEventListener("focus", handleWindowFocus);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, []);

  const entries = orderedSlugs
    .map((slug) => creaturesBySlug[slug])
    .filter((entry): entry is CreatureThreadEntry => entry !== undefined);

  if (entries.length === 0) {
    return null;
  }

  const daemonBaseUrl = getCreatureStudioBaseUrl();

  const handleSelect = (slug: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/creature/$slug", params: { slug } });
  };

  const handleClose = (slug: string) => {
    closeCreatureThread(slug);
    if (activeCreatureSlug === slug) {
      void navigate({ to: "/" });
    }
  };

  return (
    <li className="mb-1 list-none" data-testid="wilddeck-creature-sidebar-section">
      <div className="flex items-center justify-between px-2 py-1 text-3xs font-semibold tracking-wider text-sidebar-muted-foreground uppercase">
        <span>WildDeck Creatures</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label="Open WildDeck Creature Launcher"
                onClick={() => setLauncherOpen(true)}
                className="flex size-4 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              />
            }
          >
            <PlusIcon className="size-3" />
          </TooltipTrigger>
          <TooltipPopup side="right">Open or create creature (/creature)</TooltipPopup>
        </Tooltip>
      </div>
      <div className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <CreatureSidebarItem
            key={entry.creatureSlug}
            entry={entry}
            daemonBaseUrl={daemonBaseUrl}
            isActive={activeCreatureSlug === entry.creatureSlug}
            onSelect={handleSelect}
            onClose={handleClose}
          />
        ))}
      </div>
      <div className="mx-2.5 my-1.5 h-px bg-sidebar-border/60" aria-hidden />
    </li>
  );
}
