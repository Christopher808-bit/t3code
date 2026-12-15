import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../../auth/http.ts";

const DEFAULT_CREATURE_STUDIO_PORT = 4317;
const DEFAULT_WILDDECK_WORKSPACE_ROOT = "/home/christopher/Projects/WildDeck Roblox Game";
const HEALTH_TIMEOUT_MS = 1_200;
const STARTUP_POLL_MS = 250;
const STARTUP_MAX_POLLS = 40;

const daemonPortConfig = Config.Int("CREATURE_STUDIO_PORT").pipe(
  Config.withDefault(DEFAULT_CREATURE_STUDIO_PORT),
);
const daemonRootConfig = Config.String("CREATURE_STUDIO_ROOT").pipe(Config.option);

interface ManagedDaemonHandle {
  readonly scope: Scope.Closeable;
  readonly handle: ChildProcessSpawner.ChildProcessHandle;
}

const jsonResponse = (body: unknown, init?: { readonly status?: number }) =>
  HttpServerResponse.json(body, init).pipe(Effect.orDie);

const authenticateOperateRoute = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
        EnvironmentAuth.serverAuthCredentialFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(AuthOrchestrationOperateScope)) {
    return yield* failEnvironmentScopeRequired(AuthOrchestrationOperateScope);
  }
});

const probeHealth = Effect.fn("WildDeckDaemonRoute.probeHealth")(function* (baseUrl: string) {
  const httpClient = yield* HttpClient.HttpClient;
  const checkPath = (pathname: string) =>
    httpClient.get(`${baseUrl}${pathname}`).pipe(
      Effect.map((response) => response.status >= 200 && response.status < 300),
      Effect.timeout(Duration.millis(HEALTH_TIMEOUT_MS)),
      Effect.orElseSucceed(() => false),
    );
  const healthOk = yield* checkPath("/api/health");
  if (healthOk) return true;
  return yield* checkPath("/api/creatures");
});

const resolveDaemonRuntimeConfig = Effect.fn("WildDeckDaemonRoute.resolveConfig")(function* () {
  const path = yield* Path.Path;
  const rawPort = yield* daemonPortConfig.pipe(
    Effect.orElseSucceed(() => DEFAULT_CREATURE_STUDIO_PORT),
  );
  const port = Number.isInteger(rawPort) && rawPort > 0 ? rawPort : DEFAULT_CREATURE_STUDIO_PORT;
  const configuredRoot = yield* daemonRootConfig.pipe(Effect.orElseSucceed(() => Option.none()));
  const workspaceRoot = Option.match(configuredRoot, {
    onNone: () => DEFAULT_WILDDECK_WORKSPACE_ROOT,
    onSome: (creaturesRoot) =>
      path.basename(creaturesRoot) === "creatures" ? path.dirname(creaturesRoot) : creaturesRoot,
  });
  const studioDir = path.join(workspaceRoot, "tools", "creature-studio");
  const creaturesDir = Option.getOrElse(configuredRoot, () =>
    path.join(workspaceRoot, "creatures"),
  );
  return {
    port,
    baseUrl: `http://localhost:${port}`,
    probeUrl: `http://127.0.0.1:${port}`,
    workspaceRoot,
    studioDir,
    creaturesDir,
    startCommand: `cd "${studioDir}" && npm run start`,
  };
});

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverScope = yield* Effect.scope;
    const ensureMutex = Semaphore.makeUnsafe(1);
    const managedRef = yield* Ref.make<ManagedDaemonHandle | null>(null);
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const platform = yield* HostProcess.Platform;

    const stopManaged = Effect.gen(function* () {
      const current = yield* Ref.getAndSet(managedRef, null);
      if (current === null) return;
      yield* current.handle.kill({ killSignal: "SIGTERM" }).pipe(Effect.ignore);
      yield* Scope.close(current.scope, Exit.void).pipe(Effect.ignore);
    });

    yield* Effect.addFinalizer(() => stopManaged);

    const statusRoute = HttpRouter.add(
      "GET",
      "/api/wilddeck/daemon/status",
      Effect.gen(function* () {
        yield* authenticateOperateRoute();
        const cfg = yield* resolveDaemonRuntimeConfig();
        const studioPkgPath = path.join(cfg.studioDir, "package.json");
        const studioDirExists = yield* fileSystem
          .exists(studioPkgPath)
          .pipe(Effect.orElseSucceed(() => false));
        const running = yield* probeHealth(cfg.probeUrl);
        return yield* jsonResponse({
          running,
          port: cfg.port,
          baseUrl: cfg.baseUrl,
          workspaceRoot: cfg.workspaceRoot,
          studioDirExists,
          startCommand: cfg.startCommand,
        });
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    const ensureRoute = HttpRouter.add(
      "POST",
      "/api/wilddeck/daemon/ensure",
      Effect.gen(function* () {
        yield* authenticateOperateRoute();
        const cfg = yield* resolveDaemonRuntimeConfig();
        return yield* ensureMutex.withPermits(1)(
          Effect.gen(function* () {
            if (yield* probeHealth(cfg.probeUrl)) {
              return yield* jsonResponse({
                running: true,
                port: cfg.port,
                baseUrl: cfg.baseUrl,
                workspaceRoot: cfg.workspaceRoot,
                startedByServer: false,
                startCommand: cfg.startCommand,
              });
            }

            const studioPkgPath = path.join(cfg.studioDir, "package.json");
            const studioDirExists = yield* fileSystem
              .exists(studioPkgPath)
              .pipe(Effect.orElseSucceed(() => false));
            if (!studioDirExists) {
              return yield* jsonResponse(
                {
                  running: false,
                  port: cfg.port,
                  baseUrl: cfg.baseUrl,
                  workspaceRoot: cfg.workspaceRoot,
                  startedByServer: false,
                  startCommand: cfg.startCommand,
                  error: `Creature Studio not found at ${cfg.studioDir}`,
                },
                { status: 404 },
              );
            }

            yield* stopManaged;

            const builtEntry = path.join(cfg.studioDir, "dist", "server", "server", "index.js");
            const useBuilt = yield* fileSystem
              .exists(builtEntry)
              .pipe(Effect.orElseSucceed(() => false));
            const npmCmd = platform === "win32" ? "npm.cmd" : "npm";
            const command = useBuilt ? process.execPath : npmCmd;
            const args = useBuilt ? [builtEntry] : ["run", "start"];

            const childScope = yield* Scope.fork(serverScope, "sequential");
            const spawnResult = yield* spawner
              .spawn(
                ChildProcess.make(command, args, {
                  cwd: cfg.studioDir,
                  detached: false,
                  shell: false,
                  stdin: "ignore",
                  stdout: "pipe",
                  stderr: "pipe",
                  extendEnv: true,
                  env: {
                    CREATURE_STUDIO_PORT: String(cfg.port),
                    CREATURE_STUDIO_ROOT: cfg.creaturesDir,
                  },
                }),
              )
              .pipe(Scope.provide(childScope), Effect.result);

            if (spawnResult._tag === "Failure") {
              yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
              return yield* jsonResponse(
                {
                  running: false,
                  port: cfg.port,
                  baseUrl: cfg.baseUrl,
                  workspaceRoot: cfg.workspaceRoot,
                  startedByServer: false,
                  startCommand: cfg.startCommand,
                  error: `Failed to spawn Creature Studio: ${String(spawnResult.failure)}`,
                },
                { status: 503 },
              );
            }

            const childHandle = spawnResult.success;
            yield* childHandle.stdout.pipe(
              Stream.runDrain,
              Effect.ignore,
              Effect.forkIn(childScope),
            );
            yield* childHandle.stderr.pipe(
              Stream.runDrain,
              Effect.ignore,
              Effect.forkIn(childScope),
            );
            yield* Ref.set(managedRef, { scope: childScope, handle: childHandle });

            for (let attempt = 0; attempt < STARTUP_MAX_POLLS; attempt += 1) {
              if (yield* probeHealth(cfg.probeUrl)) {
                return yield* jsonResponse({
                  running: true,
                  port: cfg.port,
                  baseUrl: cfg.baseUrl,
                  workspaceRoot: cfg.workspaceRoot,
                  startedByServer: true,
                  startCommand: cfg.startCommand,
                });
              }
              const exited = yield* childHandle.exitCode.pipe(
                Effect.as(true),
                Effect.timeout(Duration.millis(10)),
                Effect.orElseSucceed(() => false),
              );
              if (exited) {
                yield* stopManaged;
                return yield* jsonResponse(
                  {
                    running: false,
                    port: cfg.port,
                    baseUrl: cfg.baseUrl,
                    workspaceRoot: cfg.workspaceRoot,
                    startedByServer: false,
                    startCommand: cfg.startCommand,
                    error: "Creature Studio daemon exited unexpectedly during startup.",
                  },
                  { status: 503 },
                );
              }
              yield* Effect.sleep(Duration.millis(STARTUP_POLL_MS));
            }

            yield* stopManaged;
            return yield* jsonResponse(
              {
                running: false,
                port: cfg.port,
                baseUrl: cfg.baseUrl,
                workspaceRoot: cfg.workspaceRoot,
                startedByServer: false,
                startCommand: cfg.startCommand,
                error: `Timed out waiting for Creature Studio daemon at ${cfg.baseUrl}`,
              },
              { status: 503 },
            );
          }),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    return Layer.mergeAll(statusRoute, ensureRoute);
  }),
);
