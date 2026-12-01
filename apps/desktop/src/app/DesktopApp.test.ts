import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));
vi.mock("@clerk/electron", () => ({ createClerkBridge: vi.fn() }));
vi.mock("@clerk/electron/storage", () => ({ storage: vi.fn() }));
vi.mock("../ipc/DesktopIpcHandlers.ts", () => ({
  installDesktopIpcHandlers: () => Effect.void,
}));
vi.mock("../updates/DesktopRemoteUpdates.ts", () => ({ listen: Effect.void }));
vi.mock("./DesktopStartupRecovery.ts", () => ({ listen: Effect.void }));
vi.mock("./DesktopStockServiceRuntime.ts", { spy: true });

import * as DesktopApp from "./DesktopApp.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyLocalStorage from "./DesktopLegacyLocalStorage.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import { readStockServicePort } from "./DesktopStockServiceRuntime.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopWslBackend from "../wsl/DesktopWslBackend.ts";

import * as BrowserImport from "../preview/BrowserImport/BrowserImport.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopManagedPolicy from "./DesktopManagedPolicy.ts";
import * as DesktopPrimaryPaste from "./DesktopPrimaryPaste.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "../ssh/DesktopSshPasswordPrompts.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import * as LoopbackTunnel from "../preview/LoopbackTunnel.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as AppleSpeech from "../speech/AppleSpeech.ts";

const portFixture = Effect.fn(function* (runtime?: string) {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-privacy-port-" });
  if (runtime !== undefined) {
    const stateDir = join(home, ".t3", "userdata");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(join(stateDir, "server-runtime.json"), runtime);
  }
  const flag = globalThis as { __T3CODE_DESKTOP_PRIVACY_IDENTITY__?: boolean };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      flag.__T3CODE_DESKTOP_PRIVACY_IDENTITY__ = true;
    }),
    () =>
      Effect.sync(() => {
        delete flag.__T3CODE_DESKTOP_PRIVACY_IDENTITY__;
      }),
  );
  return home;
});

it.effect.each([
  ["missing runtime file", undefined, 3774],
  ["malformed runtime file", "{", 3774],
  ["non-integer service port", '{"port":3774.5}', 3774],
  ["string service port", '{"port":"3774"}', 3774],
  ["stock service on 3773", '{"port":3773}', 3774],
  ["stock service on 3774", '{"port":3774,"pid":1234}', 3775],
] as const)("Privacy port scan with %s", ([, runtime, expected]) =>
  Effect.gen(function* () {
    const home = yield* portFixture(runtime);
    const probes: Array<readonly [number, string]> = [];
    const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), home).pipe(
      Effect.provide(
        Layer.mock(NetService.NetService, {
          canListenOnHost: (port, host) =>
            Effect.sync(() => {
              probes.push([port, host]);
              return true;
            }),
        }),
      ),
    );
    assert.deepEqual(selected, { port: expected, selectedByScan: true, startPort: 3774 });
    assert.deepEqual(probes, [
      [expected, "127.0.0.1"],
      [expected, "0.0.0.0"],
      [expected, "::"],
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("skips the service port after earlier candidates fail a probe", () =>
  Effect.gen(function* () {
    const home = yield* portFixture('{"port":3775}');
    const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), home).pipe(
      Effect.provide(
        Layer.mock(NetService.NetService, {
          canListenOnHost: (port, host) =>
            Effect.sync(() => {
              assert.notEqual(port, 3775);
              return port !== 3774 || host !== "::";
            }),
        }),
      ),
    );
    assert.equal(selected.port, 3776);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([3773, 3774])("uses explicit port %i and warns only on collision", (port) =>
  Effect.gen(function* () {
    const home = yield* portFixture('{"port":3774}');
    const warnings: unknown[] = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.some(port), home).pipe(
      Effect.provide(Layer.mergeAll(Layer.mock(NetService.NetService, {}), Logger.layer([logger]))),
    );
    assert.deepEqual(selected, { port, selectedByScan: false });
    assert.deepEqual(
      warnings,
      port === 3774 ? [["configured backend port is reserved by the stock T3 service"]] : [],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps port 3773 for the stock desktop without reading a runtime file", () =>
  Effect.gen(function* () {
    const reader = vi.mocked(readStockServicePort);
    reader.mockClear();
    const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), "/fixture-home");
    assert.deepEqual(selected, { port: 3773, selectedByScan: true, startPort: 3773 });
    assert.equal(reader.mock.calls.length, 0);
  }).pipe(Effect.provide(availablePortProbes)),
);

const availablePortProbes = Layer.mock(NetService.NetService, {
  canListenOnHost: () => Effect.succeed(true),
});

describe("stock runtime file handling", () => {
  describe.skipIf(!symlinksSupported)("symlink components", () => {
    it.effect.each([".t3", "userdata", "server-runtime.json"] as const)(
      "rejects a symlink at %s",
      (component) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { join } = yield* Path.Path;
          const home = yield* portFixture();
          const stock = join(home, ".t3");
          const state = join(stock, "userdata");
          const other = join(home, "separate-fixture");

          if (component === ".t3") {
            yield* fs.makeDirectory(join(other, "userdata"), { recursive: true });
            yield* fs.writeFileString(
              join(other, "userdata", "server-runtime.json"),
              '{"port":3774}',
            );
            yield* fs.symlink(other, stock);
          } else if (component === "userdata") {
            yield* fs.makeDirectory(stock);
            yield* fs.makeDirectory(other);
            yield* fs.writeFileString(join(other, "server-runtime.json"), '{"port":3774}');
            yield* fs.symlink(other, state);
          } else {
            yield* fs.makeDirectory(state, { recursive: true });
            yield* fs.writeFileString(other, '{"port":3774}');
            yield* fs.symlink(other, join(state, "server-runtime.json"));
          }

          const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), home);
          assert.equal(selected.port, 3774);
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, availablePortProbes))),
    );
  });

  describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "idle FIFO with no writer",
    () => {
      // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- A regression can block the OS open without a writer.
      it.live.each(["automatic scan", "explicit port"] as const)(
        "returns within 500 ms for %s",
        (mode) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const { join } = yield* Path.Path;
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const home = yield* portFixture();
            const state = join(home, ".t3", "userdata");
            yield* fs.makeDirectory(state, { recursive: true });
            const fifo = join(state, "server-runtime.json");
            const exit = yield* spawner.exitCode(ChildProcess.make("mkfifo", [fifo]));
            assert.equal(Number(exit), 0);

            const explicit = mode === "explicit port";
            const selected = yield* DesktopApp.resolveDesktopBackendPort(
              explicit ? Option.some(48123) : Option.none(),
              home,
            ).pipe(Effect.timeout("500 millis"));
            assert.equal(selected.port, explicit ? 48123 : 3774);
            assert.equal(selected.selectedByScan, !explicit);
          }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, availablePortProbes))),
        2_000,
      );
    },
  );

  it.effect.each([
    ["accepts exactly 64 KiB", '{"port":3774}'.padEnd(64 * 1024), 3775],
    ["rejects 64 KiB plus one byte", '{"port":3774}'.padEnd(64 * 1024 + 1), 3774],
    [
      "rejects valid JSON with a 2 MiB extra field",
      JSON.stringify({ port: 3774, fixture: "a".repeat(2 << 20) }),
      3774,
    ],
  ] as const)("%s", ([, runtime, expected]) =>
    Effect.gen(function* () {
      const home = yield* portFixture(runtime);
      const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), home);
      assert.equal(selected.port, expected);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, availablePortProbes))),
  );

  it.effect("rejects a directory at the leaf", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { join } = yield* Path.Path;
      const home = yield* portFixture();
      yield* fs.makeDirectory(join(home, ".t3", "userdata", "server-runtime.json"), {
        recursive: true,
      });
      const selected = yield* DesktopApp.resolveDesktopBackendPort(Option.none(), home);
      assert.equal(selected.port, 3774);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, availablePortProbes))),
  );
});

interface StubbedDesktop {
  readonly localEnvironmentEnabled: boolean;
  readonly environment: Partial<DesktopEnvironment.DesktopEnvironment["Service"]>;
  readonly fileSystem: Layer.Layer<FileSystem.FileSystem>;
  readonly record: (event: string) => Effect.Effect<void>;
  readonly windowStarted: Deferred.Deferred<void>;
  readonly registerLinuxUrlHandler: Effect.Effect<void>;
  readonly backends?: ReadonlyArray<{ readonly stop: () => Effect.Effect<void> }>;
  readonly flushRendererHistory?: Effect.Effect<void>;
  readonly tokenRequested?: Deferred.Deferred<void>;
  readonly activationStarted?: Deferred.Deferred<void>;
}

const runStubbedDesktop = (stub: StubbedDesktop) =>
  Effect.gen(function* () {
    const quitting = yield* Ref.make(false);
    const runApp = DesktopApp.program
      .pipe(
        Effect.provide(NodeCrypto.layer),
        Effect.provideService(DesktopAppIdentity.DesktopAppIdentity, {
          resolveUserDataPath: Effect.succeed("/isolated/userdata"),
          configure: stub.record("identity"),
        } as DesktopAppIdentity.DesktopAppIdentity["Service"]),
        Effect.provideService(ElectronApp.ElectronApp, {
          setPath: () => Effect.void,
          whenReady: stub.record("ready"),
        } as unknown as ElectronApp.ElectronApp["Service"]),
        Effect.provideService(ElectronDialog.ElectronDialog, {
          showErrorBox: () => Effect.die("unexpected fatal startup error"),
        } as unknown as ElectronDialog.ElectronDialog["Service"]),
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          platform: "linux",
          isDevelopment: false,
          isPackaged: true,
          stateDir: "/isolated/userdata",
          configuredBackendPort: Option.some(3773),
          defaultDesktopSettings: { serverExposureMode: "local-only" },
          ...stub.environment,
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        Effect.provideService(DesktopPreReadyPlatform.DesktopPreReadyElectronOptions, {
          linux: null,
          linuxPasswordStoreCommandLine: "basic",
        }),
        Effect.provideService(DesktopShellEnvironment.DesktopShellEnvironment, {
          installIntoProcess: Effect.succeed(true),
          awaitDiscovery: Effect.succeed(true),
          awaitUserShellDiscovery: Effect.succeed(true),
          discoveryFinished: Effect.succeed(true),
          updates: Stream.empty,
        }),
        Effect.provideService(DesktopAppSettings.DesktopAppSettings, {
          load: Effect.void,
          get: Effect.succeed({
            localEnvironmentEnabled: stub.localEnvironmentEnabled,
            serverExposureMode: "local-only",
          }),
        } as unknown as DesktopAppSettings.DesktopAppSettings["Service"]),
        Effect.provideService(DesktopLifecycle.DesktopLifecycle, {
          register: Effect.void,
          relaunch: () => Effect.void,
        }),
        Effect.provideService(DesktopClerk.DesktopClerk, {
          configure: Effect.void,
        } as DesktopClerk.DesktopClerk["Service"]),
        Effect.provideService(ElectronSafeStorage.ElectronSafeStorage, {
          selectedStorageBackend: Effect.succeedNone,
        } as unknown as ElectronSafeStorage.ElectronSafeStorage["Service"]),
        Effect.provideService(PreviewPasskeys.PreviewPasskeys, {
          configure: Effect.void,
        } as PreviewPasskeys.PreviewPasskeys["Service"]),
        Effect.provideService(DesktopApplicationMenu.DesktopApplicationMenu, {
          configure: stub.record("menu"),
        }),
        Effect.provideService(DesktopUpdates.DesktopUpdates, {
          configure: Effect.void,
        } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
        Effect.provideService(DesktopLinuxUrlHandler.DesktopLinuxUrlHandler, {
          register: stub.registerLinuxUrlHandler,
        }),
      )
      .pipe(
        Effect.provideService(ElectronProtocol.ElectronProtocol, {
          registerDesktopProtocol: () => Effect.void,
        } as unknown as ElectronProtocol.ElectronProtocol["Service"]),
        Effect.provideService(DesktopLegacyLocalStorage.DesktopLegacyLocalStorage, {
          load: () => Effect.void,
        } as unknown as DesktopLegacyLocalStorage.DesktopLegacyLocalStorage["Service"]),
        Effect.provideService(DesktopSnapShot.DesktopSnapShot, {
          initialize: Effect.void,
        } as DesktopSnapShot.DesktopSnapShot["Service"]),
        Effect.provideService(DesktopState.DesktopState, {
          quitting,
        } as DesktopState.DesktopState["Service"]),
        Effect.provideService(DesktopWindow.DesktopWindow, {
          ensureMain: stub
            .record("window")
            .pipe(Effect.andThen(Deferred.succeed(stub.windowStarted, undefined))),
          createMainIfBackendReady: stub
            .record("window")
            .pipe(Effect.andThen(Deferred.succeed(stub.windowStarted, undefined))),
        } as unknown as DesktopWindow.DesktopWindow["Service"]),
        Effect.provideService(DesktopBackendPool.DesktopBackendPool, {
          primary: Effect.succeed({
            start: stub.record("backend"),
            currentConfig: Effect.succeedSome({ preflightFailure: Option.none() }),
          }),
          list: Effect.succeed(stub.backends ?? []),
        } as unknown as DesktopBackendPool.DesktopBackendPool["Service"]),
        Effect.provideService(DesktopServerExposure.DesktopServerExposure, {
          configureFromSettings: () => Effect.succeed({ mode: "local-only" }),
          backendConfig: Effect.succeed({ httpBaseUrl: new URL("http://127.0.0.1:3773") }),
        } as unknown as DesktopServerExposure.DesktopServerExposure["Service"]),
        Effect.provideService(DesktopWslBackend.DesktopWslBackend, {
          reconcile: Effect.void,
        } as DesktopWslBackend.DesktopWslBackend["Service"]),
        Effect.provideService(DesktopAppActivation.DesktopAppActivation, {
          start: stub.activationStarted
            ? Deferred.succeed(stub.activationStarted, undefined)
            : Effect.void,
        } as unknown as DesktopAppActivation.DesktopAppActivation["Service"]),
        Effect.provideService(DesktopRendererHistory.DesktopRendererHistory, {
          shutdown: stub.flushRendererHistory ?? Effect.void,
        } as DesktopRendererHistory.DesktopRendererHistory["Service"]),
      );
    return yield* runApp.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(BrowserImport.BrowserImport, {}),
          Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {}),
          Layer.mock(DesktopBackendConfiguration.DesktopBackendConfiguration, {}),
          Layer.mock(DesktopCliCommand.DesktopCliCommand, {}),
          Layer.mock(DesktopClientSettings.DesktopClientSettings, {}),
          Layer.mock(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, {}),
          Layer.mock(DesktopIpc.DesktopIpc, {}),
          Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
            getBearerToken: stub
              .record("token")
              .pipe(
                Effect.andThen(
                  stub.tokenRequested
                    ? Deferred.succeed(stub.tokenRequested, undefined)
                    : Effect.void,
                ),
                Effect.as("token"),
              ),
          }),
          Layer.mock(DesktopManagedPolicy.DesktopManagedPolicy, {}),
          Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: true }),
          Layer.mock(DesktopSshEnvironment.DesktopSshEnvironment, {}),
          Layer.mock(DesktopSshPasswordPrompts.DesktopSshPasswordPrompts, {}),
          Layer.mock(DesktopTelemetryPublisher.DesktopTelemetryPublisher, {}),
          Layer.mock(DesktopWebLinks.DesktopWebLinks, {}),
          Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
          Layer.mock(ElectronMenu.ElectronMenu, {}),
          Layer.mock(ElectronShell.ElectronShell, {}),
          Layer.mock(ElectronTheme.ElectronTheme, {}),
          Layer.mock(ElectronWindow.ElectronWindow, {}),
          Layer.mock(MacPermissions.MacPermissions, {}),
          Layer.mock(AppleSpeech.AppleSpeech, {}),
          Layer.mock(LoopbackTunnel.LoopbackTunnel, {}),
          Layer.mock(PreviewManager.PreviewManager, {
            isBrowserPartition: () => {
              throw new Error("unexpected browser partition lookup");
            },
          }),
          stub.fileSystem,
          Layer.mock(NetService.NetService, {}),
          Path.layer,
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("unexpected HTTP request")),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  });

it.effect.each([false, true])(
  "stops backends together before flushing history and cancels Linux registration, stop defect=%s",
  (stopDefect) =>
    Effect.gen(function* () {
      const registrationStarted = yield* Deferred.make<void>();
      const releaseRegistration = yield* Deferred.make<void>();
      const registrationStopped = yield* Deferred.make<void>();
      const windowStarted = yield* Deferred.make<void>();
      const firstStopStarted = yield* Deferred.make<void>();
      const secondStopStarted = yield* Deferred.make<void>();
      const releaseStops = yield* Deferred.make<void>();
      const historyStarted = yield* Deferred.make<void>();
      const releaseHistory = yield* Deferred.make<void>();
      const tokenRequested = yield* Deferred.make<void>();
      const events: string[] = [];
      const app = yield* runStubbedDesktop({
        localEnvironmentEnabled: true,
        environment: {},
        fileSystem: FileSystem.layerNoop({}),
        record: (event) =>
          Effect.sync(() => {
            events.push(event);
          }),
        windowStarted,
        tokenRequested,
        registerLinuxUrlHandler: Deferred.succeed(registrationStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseRegistration)),
          Effect.ensuring(Deferred.succeed(registrationStopped, undefined)),
        ),
        backends: [
          {
            stop: () =>
              Deferred.succeed(firstStopStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseStops)),
                Effect.andThen(stopDefect ? Effect.die("stop defect") : Effect.void),
              ),
          },
          {
            stop: () =>
              Deferred.succeed(secondStopStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseStops)),
              ),
          },
        ],
        flushRendererHistory: Deferred.succeed(historyStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseHistory)),
          Effect.asVoid,
        ),
      });
      yield* Deferred.await(registrationStarted);
      yield* Deferred.await(windowStarted);
      yield* Deferred.await(tokenRequested);
      // The backend spawns before menus, and its token is minted without waiting for the renderer.
      assert.deepEqual(
        events.filter((event) => event !== "token"),
        ["identity", "ready", "identity", "backend", "menu", "window"],
      );
      assert.isAbove(events.indexOf("token"), events.indexOf("backend"));
      assert.isFalse(yield* Deferred.isDone(registrationStopped));
      const shutdown = yield* DesktopShutdown.DesktopShutdown;
      yield* shutdown.request;
      yield* Deferred.await(firstStopStarted);
      yield* Deferred.await(secondStopStarted);
      assert.isFalse(yield* Deferred.isDone(historyStarted));
      assert.isFalse(yield* shutdown.isComplete);
      yield* Deferred.succeed(releaseStops, undefined);
      yield* Deferred.await(historyStarted);
      assert.isFalse(yield* shutdown.isComplete);
      yield* Deferred.succeed(releaseHistory, undefined);
      const result = yield* Fiber.await(app);
      assert.equal(Exit.isFailure(result), stopDefect);
      assert.isTrue(yield* shutdown.isComplete);
      assert.isTrue(yield* Deferred.isDone(registrationStopped));
    }).pipe(Effect.provide(DesktopShutdown.layer)),
);

it.effect(
  "points a stale t3 launcher at the updated AppImage and accepts t3 <dir> with Local environment off",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-app-" });
      const launcher = DesktopCliShim.launcherPath({
        path,
        baseDir,
        platform: "linux",
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const removedAppImage = path.join(baseDir, "T3-Code-0.1.6-x86_64.AppImage");
      const updatedAppImage = path.join(baseDir, "T3-Code-0.1.7-x86_64.AppImage");
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(
        launcher,
        DesktopCliShim.renderCliShim({
          target: { kind: "appimage", appImage: removedAppImage, executableName: "t3code" },
          shimPath: launcher,
          t3Home: baseDir,
        }),
      );
      yield* fs.writeFileString(updatedAppImage, "", { mode: 0o755 });
      const windowStarted = yield* Deferred.make<void>();
      const activationStarted = yield* Deferred.make<void>();

      const app = yield* runStubbedDesktop({
        localEnvironmentEnabled: false,
        activationStarted,
        environment: {
          path,
          baseDir,
          serverRoot: path.join(baseDir, "resources", "app.asar"),
          appImagePath: Option.some(updatedAppImage),
        },
        fileSystem: Layer.succeed(FileSystem.FileSystem, fs),
        record: () => Effect.void,
        windowStarted,
        registerLinuxUrlHandler: Effect.void,
      });
      yield* Deferred.await(windowStarted);
      yield* (yield* DesktopShutdown.DesktopShutdown).request;
      yield* Fiber.join(app);

      const content = yield* fs.readFileString(launcher);
      assert.include(
        content,
        `app='${updatedAppImage}'`,
        "startup left the t3 launcher pointing at the removed AppImage",
      );
      assert.isTrue(
        yield* Deferred.isDone(activationStarted),
        "startup left the t3 <dir> control socket closed",
      );
    }).pipe(Effect.provide(Layer.mergeAll(DesktopShutdown.layer, NodeServices.layer))),
);
