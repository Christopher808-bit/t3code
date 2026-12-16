/* oxlint-disable t3code/no-untranslated-copy -- WildDeck thin-shell UI uses English labels without modifying upstream locale catalogs. */
import { useRouter } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BoxIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  RefreshCwIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useTheme } from "~/hooks/useTheme";
import { randomUUID } from "~/lib/utils";
import {
  CREATURE_STUDIO_START_COMMAND,
  WILDDECK_WORKSPACE_ROOT,
  getCreatureStudioBaseUrl,
  getCreatureStudioPort,
  type CreatureToHostMessage,
  type HostToCreatureMessage,
  type ThemeTokensPayload,
} from "./contract";
import {
  ensureCreatureDaemon,
  openRawStageThread,
  type DaemonEnsureResult,
} from "./creatureCommandHandler";
import {
  getBoundStageThreadsIdMap,
  makeCreatureThreadId,
  useCreatureShellStore,
} from "./creatureShellStore";
import { wildDeckStageDispatcher } from "./stageDispatcher";

interface CreatureShellPaneProps {
  readonly creatureSlug: string;
}

function isAllowedDaemonOrigin(origin: string, port: number): boolean {
  return origin === `http://localhost:${port}` || origin === `http://127.0.0.1:${port}`;
}

function readThemeTokens(mode: "dark" | "light"): ThemeTokensPayload {
  if (typeof document === "undefined") {
    return { mode, cssVars: {} };
  }
  const style = getComputedStyle(document.documentElement);
  const varNames = [
    "--background",
    "--foreground",
    "--card",
    "--card-foreground",
    "--border",
    "--primary",
    "--primary-foreground",
    "--muted",
    "--muted-foreground",
    "--accent",
    "--accent-foreground",
  ];
  const cssVars: Record<string, string> = {};
  for (const name of varNames) {
    const val = style.getPropertyValue(name).trim();
    if (val) cssVars[name] = val;
  }
  return { mode, cssVars };
}

export function CreatureShellPane({ creatureSlug }: CreatureShellPaneProps) {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const entry = useCreatureShellStore((state) => state.creaturesBySlug[creatureSlug]);
  const ensureCreaturePlaceholder = useCreatureShellStore(
    (state) => state.ensureCreaturePlaceholder,
  );
  const updateSidebarStatus = useCreatureShellStore((state) => state.updateSidebarStatus);
  const closeCreatureThread = useCreatureShellStore((state) => state.closeCreatureThread);
  const setLauncherOpen = useCreatureShellStore((state) => state.setLauncherOpen);

  const [bridgeNonce] = useState(() => randomUUID());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [daemonState, setDaemonState] = useState<
    | { readonly status: "checking" }
    | { readonly status: "ready"; readonly baseUrl: string; readonly port: number }
    | { readonly status: "offline"; readonly info: DaemonEnsureResult }
  >({ status: "checking" });
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);

  const t3ThreadId = entry?.t3ThreadId ?? makeCreatureThreadId(creatureSlug);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures an open sidebar entry exists for deep-linked /creature/:slug routes
  useEffect(() => {
    ensureCreaturePlaceholder(creatureSlug);
  }, [creatureSlug, ensureCreaturePlaceholder]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes local Creature Studio health on mount and triggers server auto-start when offline
  useEffect(() => {
    let cancelled = false;
    void ensureCreatureDaemon().then((result) => {
      if (cancelled) return;
      if (result.running) {
        setDaemonState({ status: "ready", baseUrl: result.baseUrl, port: result.port });
      } else {
        setDaemonState({ status: "offline", info: result });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const daemonBaseUrl =
    daemonState.status === "ready" ? daemonState.baseUrl : getCreatureStudioBaseUrl();
  const daemonPort = daemonState.status === "ready" ? daemonState.port : getCreatureStudioPort();

  const embedUrl =
    daemonState.status === "ready"
      ? (() => {
          const url = new URL(`/creature/${encodeURIComponent(creatureSlug)}`, daemonBaseUrl);
          url.searchParams.set("embed", "t3");
          url.searchParams.set("t3ThreadId", t3ThreadId);
          if (reloadNonce > 0) {
            url.searchParams.set("r", String(reloadNonce));
          }
          url.hash = `bridgeNonce=${encodeURIComponent(bridgeNonce)}`;
          return url.toString();
        })()
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridges typed window.postMessage events and StageDispatcher updates with the embedded Creature Studio iframe
  useEffect(() => {
    if (daemonState.status !== "ready") return;

    const unsubscribeHostEvents = wildDeckStageDispatcher.subscribeCreatureEvents(
      creatureSlug,
      (hostEvent) => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        const targetOrigin = new URL(daemonState.baseUrl).origin;
        win.postMessage(
          {
            ...hostEvent,
            payload: { ...hostEvent.payload, bridgeNonce },
          } as HostToCreatureMessage,
          targetOrigin,
        );
      },
    );

    const onMessage = async (event: MessageEvent<unknown>) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (!isAllowedDaemonOrigin(event.origin, daemonState.port)) return;

      const data = event.data as Partial<CreatureToHostMessage> | null;
      if (!data || data.source !== "wilddeck-creature-studio") return;
      if (data.creatureSlug !== creatureSlug) return;
      if (!data.payload || data.payload.bridgeNonce !== bridgeNonce) return;

      const msg = data as CreatureToHostMessage;
      switch (msg.type) {
        case "bridge.ready": {
          setBridgeConnected(true);
          updateSidebarStatus(creatureSlug, {
            ...(msg.payload.currentStage ? { currentStage: msg.payload.currentStage } : {}),
            ...(Array.isArray(msg.payload.activeStages)
              ? { activeStages: msg.payload.activeStages }
              : {}),
            ...(typeof msg.payload.workingCount === "number"
              ? { workingCount: msg.payload.workingCount }
              : {}),
            ...(typeof msg.payload.reviewCount === "number"
              ? { reviewCount: msg.payload.reviewCount }
              : {}),
            ...(typeof msg.payload.summaryLabel === "string" && msg.payload.summaryLabel.length > 0
              ? { summaryLabel: msg.payload.summaryLabel }
              : {}),
            ...(msg.payload.activeVersion !== undefined
              ? { activeVersion: msg.payload.activeVersion }
              : {}),
            ...(msg.payload.sidebarStatus ? { sidebarStatus: msg.payload.sidebarStatus } : {}),
            ...(typeof msg.payload.thumbnailUrl === "string" && msg.payload.thumbnailUrl.length > 0
              ? { thumbnailUrl: msg.payload.thumbnailUrl }
              : {}),
            updatedAt: new Date().toISOString(),
          });
          const win = iframeRef.current?.contentWindow;
          if (win) {
            const targetOrigin = new URL(daemonState.baseUrl).origin;
            win.postMessage(
              {
                source: "t3-shell",
                type: "host.init",
                creatureSlug,
                payload: {
                  bridgeNonce,
                  t3ThreadId,
                  daemonUrl: daemonState.baseUrl,
                  workspaceRoot: WILDDECK_WORKSPACE_ROOT,
                  hostOrigin: window.location.origin,
                  theme: readThemeTokens(resolvedTheme),
                  boundStageThreads: getBoundStageThreadsIdMap(creatureSlug),
                  activeRuns: wildDeckStageDispatcher.getActiveRuns(creatureSlug),
                },
              } satisfies HostToCreatureMessage,
              targetOrigin,
            );
          }
          break;
        }

        case "sidebar.status": {
          updateSidebarStatus(creatureSlug, {
            ...(typeof msg.payload.displayName === "string" && msg.payload.displayName.length > 0
              ? { displayName: msg.payload.displayName }
              : {}),
            ...(msg.payload.currentStage ? { currentStage: msg.payload.currentStage } : {}),
            ...(Array.isArray(msg.payload.activeStages)
              ? { activeStages: msg.payload.activeStages }
              : {}),
            ...(typeof msg.payload.workingCount === "number"
              ? { workingCount: msg.payload.workingCount }
              : {}),
            ...(typeof msg.payload.reviewCount === "number"
              ? { reviewCount: msg.payload.reviewCount }
              : {}),
            ...(typeof msg.payload.summaryLabel === "string" && msg.payload.summaryLabel.length > 0
              ? { summaryLabel: msg.payload.summaryLabel }
              : {}),
            ...(msg.payload.activeVersion !== undefined
              ? { activeVersion: msg.payload.activeVersion }
              : {}),
            ...(msg.payload.approvedVersion !== undefined
              ? { approvedVersion: msg.payload.approvedVersion }
              : {}),
            ...(msg.payload.status ? { sidebarStatus: msg.payload.status } : {}),
            ...(typeof msg.payload.stale === "boolean" ? { stale: msg.payload.stale } : {}),
            ...(typeof msg.payload.staleStageCount === "number"
              ? { staleStageCount: msg.payload.staleStageCount }
              : {}),
            ...(typeof msg.payload.thumbnailUrl === "string" && msg.payload.thumbnailUrl.length > 0
              ? { thumbnailUrl: msg.payload.thumbnailUrl }
              : {}),
            ...(typeof msg.payload.updatedAt === "string" && msg.payload.updatedAt.length > 0
              ? { updatedAt: msg.payload.updatedAt }
              : {}),
          });
          break;
        }

        case "stage.dispatch": {
          await wildDeckStageDispatcher.dispatchStage(
            creatureSlug,
            msg.payload,
            daemonState.baseUrl,
          );
          break;
        }

        case "stage.stop": {
          void wildDeckStageDispatcher.stopStage(creatureSlug, msg.payload, daemonState.baseUrl);
          break;
        }

        case "stage.chat.send": {
          const fallbackThreadId =
            msg.payload.threadId ??
            getBoundStageThreadsIdMap(creatureSlug)[msg.payload.stageId] ??
            null;
          await wildDeckStageDispatcher.forwardUserChatMessage(
            creatureSlug,
            {
              ...msg.payload,
              threadId: fallbackThreadId,
            },
            daemonState.baseUrl,
          );
          break;
        }

        case "thread.openRaw": {
          await openRawStageThread(
            creatureSlug,
            msg.payload.stageId,
            router,
            msg.payload.subAssetKey,
            msg.payload.threadId,
          );
          break;
        }
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      unsubscribeHostEvents();
    };
  }, [
    bridgeNonce,
    creatureSlug,
    daemonState,
    resolvedTheme,
    router,
    t3ThreadId,
    updateSidebarStatus,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes T3 theme changes to the embedded Creature Studio iframe
  useEffect(() => {
    if (!bridgeConnected || daemonState.status !== "ready") return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const targetOrigin = new URL(daemonState.baseUrl).origin;
    win.postMessage(
      {
        source: "t3-shell",
        type: "theme.change",
        creatureSlug,
        payload: {
          ...readThemeTokens(resolvedTheme),
          bridgeNonce,
        },
      } satisfies HostToCreatureMessage,
      targetOrigin,
    );
  }, [bridgeConnected, bridgeNonce, creatureSlug, daemonState, resolvedTheme]);

  const boundStageThread = entry?.boundStageThreads[entry.currentStage] ?? null;

  const handleRetry = () => {
    setBridgeConnected(false);
    setDaemonState({ status: "checking" });
    void ensureCreatureDaemon().then((result) => {
      if (result.running) {
        setDaemonState({ status: "ready", baseUrl: result.baseUrl, port: result.port });
      } else {
        setDaemonState({ status: "offline", info: result });
      }
    });
  };

  const handleCopyCommand = () => {
    void navigator.clipboard.writeText(CREATURE_STUDIO_START_COMMAND).then(() => {
      setCopiedCommand(true);
      window.setTimeout(() => setCopiedCommand(false), 1800);
    });
  };

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-background"
      data-testid={`creature-shell-pane-${creatureSlug}`}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <BoxIcon className="size-4 shrink-0 text-primary" />
          <span className="truncate text-xs font-semibold">
            {entry?.displayName ?? creatureSlug}
          </span>
          <Badge size="sm" variant="outline">
            {creatureSlug}
          </Badge>
          {entry ? (
            <>
              <Badge size="sm" variant="secondary">
                {entry.currentStage}
              </Badge>
              <span className="hidden truncate text-2xs text-muted-foreground sm:inline">
                {entry.summaryLabel}
              </span>
            </>
          ) : null}
          {daemonState.status === "ready" ? (
            <Badge size="sm" variant="success">
              {bridgeConnected ? `Connected :${daemonPort}` : `Daemon :${daemonPort}`}
            </Badge>
          ) : daemonState.status === "checking" ? (
            <Badge size="sm" variant="info">
              Connecting…
            </Badge>
          ) : (
            <Badge size="sm" variant="error">
              Daemon Offline
            </Badge>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {boundStageThread ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      void openRawStageThread(creatureSlug, entry?.currentStage, router)
                    }
                  />
                }
              >
                <ExternalLinkIcon className="size-3" />
                <span>Raw Thread</span>
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                Open raw specialist T3 thread for {entry?.currentStage}
              </TooltipPopup>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger
              render={<Button size="xs" variant="ghost" onClick={() => setLauncherOpen(true)} />}
            >
              <FolderOpenIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Open Creature Launcher (/creature)</TooltipPopup>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    if (daemonState.status === "ready") {
                      setBridgeConnected(false);
                      setReloadNonce((n) => n + 1);
                    } else {
                      handleRetry();
                    }
                  }}
                />
              }
            >
              <RefreshCwIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Reload Creature Studio frame</TooltipPopup>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    closeCreatureThread(creatureSlug);
                    void router.navigate({ to: "/" });
                  }}
                />
              }
            >
              <XIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Close creature tab</TooltipPopup>
          </Tooltip>
        </div>
      </header>

      {daemonState.status === "checking" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
          <RefreshCwIcon className="size-5 animate-spin text-primary" />
          <p className="font-medium text-foreground">
            Connecting to WildDeck Creature Studio on port {daemonPort}…
          </p>
          <p className="text-xs text-muted-foreground">Checking {daemonBaseUrl}/api/health</p>
        </div>
      ) : daemonState.status === "offline" ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-xl rounded-xl border border-border bg-card p-6 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-destructive/12 text-destructive">
                <AlertTriangleIcon className="size-5" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h2 className="text-sm font-semibold text-foreground">
                  WildDeck Creature Studio daemon is offline
                </h2>
                <p className="text-xs text-muted-foreground">
                  {daemonState.info.error ??
                    `Could not reach ${daemonBaseUrl}/api/health. Start Creature Studio locally, then click Retry.`}
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-border bg-muted/50 p-3">
              <div className="mb-1.5 flex items-center justify-between text-2xs font-medium text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <TerminalIcon className="size-3.5" />
                  1-Line Start Command
                </span>
                <Button size="xs" variant="ghost" onClick={handleCopyCommand}>
                  {copiedCommand ? (
                    <>
                      <CheckIcon className="size-3 text-success" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
              </div>
              <pre className="overflow-x-auto font-mono text-xs text-foreground select-all">
                <code>{CREATURE_STUDIO_START_COMMAND}</code>
              </pre>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setLauncherOpen(true)}>
                Open Launcher
              </Button>
              <Button size="sm" variant="default" onClick={handleRetry}>
                <RefreshCwIcon className="size-3.5" />
                <span>Retry Connection</span>
              </Button>
            </div>
          </div>
        </div>
      ) : embedUrl ? (
        <iframe
          ref={iframeRef}
          title={`WildDeck Creature Studio: ${entry?.displayName ?? creatureSlug}`}
          src={embedUrl}
          // oxlint-disable-next-line react/iframe-missing-sandbox -- Creature Studio iframe runs on loopback and requires scripts + same-origin REST/WS/WebGL, authenticated via bridgeNonce and origin allowlist.
          sandbox="allow-scripts allow-same-origin allow-downloads allow-forms allow-popups"
          allow="autoplay; fullscreen; clipboard-read; clipboard-write"
          referrerPolicy="no-referrer"
          className="h-full w-full flex-1 border-0 bg-background"
        />
      ) : null}
    </div>
  );
}
