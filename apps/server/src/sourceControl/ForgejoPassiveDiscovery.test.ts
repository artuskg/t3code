// @effect-diagnostics nodeBuiltinImport:off -- Real stub gt and fj executables, spawned outside Effect so no other PATH entry can answer.
// Privacy fork: passive source-control discovery spawns no Forgejo or Gitea CLI. Real stub `gt`
// and `fj` executables on PATH log every invocation, so a spawn shows up whatever its arguments.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  SourceControlProviderKind,
  VcsProcessExitError,
  VcsProcessSpawnError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Discovery from "@t3tools/source-control-core/server/discovery";
import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as ForgejoDriver from "@t3tools/source-control-forgejo/server/driver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { fakeSourceControlProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as VcsDriver from "../vcs/VcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
/** Matches only the stub gt login, so refinement must ask gt; the fj login is elsewhere. */
const REMOTE = "https://git.stub.test/maria/project.git";

interface Stubs {
  readonly dir: string;
  readonly home: string;
  readonly log: string;
  readonly calls: () => ReadonlyArray<string>;
}

/** Stub CLIs that log their argv. `fjSignedIn` writes an fj login (a fake token) into the home. */
function makeStubs(scenario: string, options: { readonly fjSignedIn: boolean }): Stubs {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `t3-forge-stubs-${scenario}-`));
  const dir = NodePath.join(root, "bin");
  const home = NodePath.join(root, "home");
  const log = NodePath.join(root, "calls.log");
  NodeFS.mkdirSync(dir);
  NodeFS.mkdirSync(home);
  const record = `printf '%s' "\${0##*/}" >> '${log}'; for a in "$@"; do printf ' %s' "$a" >> '${log}'; done; printf '\\n' >> '${log}'`;
  const gtAccounts = JSON.stringify([
    { host: "https://git.stub.test", user: "maria", active: true },
  ]);
  NodeFS.writeFileSync(
    NodePath.join(dir, "gt"),
    `#!/bin/sh\n${record}\ncase "$1" in\n  version) echo "gt version 2.0.0 (stub)" ;;\n  auth) printf '%s\\n' '${gtAccounts}' ;;\n  config) exit 1 ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(
    NodePath.join(dir, "fj"),
    `#!/bin/sh\n${record}\ncase "$1" in\n  version) echo "fj 0.6.0 (stub)" ;;\n  --host) echo "maria" ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  if (options.fjSignedIn) {
    const keys = NodePath.join(home, "Library", "Application Support", "forgejo-cli.forgejo-cli");
    NodeFS.mkdirSync(keys, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(keys, "keys.json"),
      JSON.stringify({
        hosts: { "fj.stub.test": { type: "Application", token: "stub-not-a-token" } },
      }),
    );
  }
  return {
    dir,
    home,
    log,
    calls: () =>
      NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").split("\n").filter(Boolean) : [],
  };
}

/** Spawns for real, with only the stub directory on PATH. */
const stubRun =
  (stubs: Stubs): SourceControlHost.SourceControlHost["Service"]["process"]["run"] =>
  (input) =>
    Effect.suspend(
      (): ReturnType<SourceControlHost.SourceControlHost["Service"]["process"]["run"]> => {
        const result = NodeChildProcess.spawnSync(input.command, [...input.args], {
          cwd: stubs.home,
          env: { PATH: stubs.dir, HOME: stubs.home },
          encoding: "utf8",
          timeout: 10_000,
          ...(input.stdin === undefined ? {} : { input: input.stdin }),
        });
        const context = { operation: input.operation, command: input.command, cwd: input.cwd };
        if (result.error)
          return Effect.fail(new VcsProcessSpawnError({ ...context, cause: result.error }));
        const exitCode = result.status ?? 1;
        if (exitCode !== 0 && input.allowNonZeroExit !== true)
          return Effect.fail(
            new VcsProcessExitError({ ...context, exitCode, detail: result.stderr }),
          );
        return Effect.succeed(
          TestSourceControlHost.processOutput(result.stdout, {
            stderr: result.stderr,
            exitCode: ChildProcessSpawner.ExitCode(exitCode),
          }),
        );
      },
    );

function withRegistry<A, E>(
  stubs: Stubs,
  body: (
    registry: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
  ) => Effect.Effect<A, E>,
) {
  const host = TestSourceControlHost.layer({ process: { run: stubRun(stubs) } });
  const driver = {
    listRemotes: () =>
      Effect.succeed({
        remotes: [{ name: "origin", url: REMOTE, pushUrl: Option.none(), isPrimary: true }],
        freshness: {
          source: "live-local" as const,
          observedAt: TEST_EPOCH,
          expiresAt: Option.none(),
        },
      }),
  } satisfies Partial<VcsDriver.VcsDriver["Service"]>;
  return Effect.gen(function* () {
    // The production Forgejo driver, so discovery runs the real gt and fj probes.
    const { discovery } = yield* ForgejoDriver.driver.make;
    const registry = yield* SourceControlProviderRegistry.makeWithProviders([
      { kind: discovery.kind, provider: fakeSourceControlProvider("forgejo"), discovery },
    ]);
    return yield* body(registry);
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.HomeDirectory, stubs.home),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Environment, { PATH: stubs.dir, HOME: stubs.home }),
    Effect.provide(
      Layer.mergeAll(
        host,
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
        Digest.layerWebCrypto,
        Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
          resolve: () =>
            Effect.succeed({
              kind: "git",
              repository: {
                kind: "git",
                rootPath: stubs.home,
                metadataPath: null,
                freshness: {
                  source: "live-local" as const,
                  observedAt: TEST_EPOCH,
                  expiresAt: Option.none(),
                },
              },
              driver: driver as unknown as VcsDriver.VcsDriver["Service"],
            }),
        }),
        ServerSettings.ServerSettingsService.layerTest(),
        ServerConfig.layerTest(stubs.home, { prefix: "t3-forge-passive-test-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        NodeServices.layer,
        // No request leaves the test; fj's account lookup sees a rejected token.
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 401 }))),
          ),
        ),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
      ),
    ),
  );
}

it.effect("(a) passive and palette-mount discovery ask neither gt nor fj, both signed in", () => {
  const stubs = makeStubs("a", { fjSignedIn: true });
  return withRegistry(stubs, (registry) =>
    Effect.gen(function* () {
      // The palette mount, thread views and Settings all reach this.
      const [item] = yield* registry.discover;
      yield* registry.discover;
      // Repository identity, thread titles and status resolve the remote passively.
      const handle = yield* registry.resolveHandle({ cwd: stubs.home });
      assert.deepStrictEqual(stubs.calls(), []);
      assert.strictEqual(item?.status, "available");
      assert.strictEqual(item?.executable, "fj");
      assert.strictEqual(item?.auth.status, "unknown");
      assert.deepStrictEqual(item?.auth.detail, Option.some(Discovery.NOT_CHECKED_DETAIL));
      assert.strictEqual(handle.context?.provider.kind, SourceControlProviderKind.make("unknown"));
    }),
  );
});

it.effect("(b) an explicit host-scoped action still asks gt and fj", () => {
  const stubs = makeStubs("b", { fjSignedIn: true });
  return withRegistry(stubs, (registry) =>
    Effect.gen(function* () {
      // Passive first, so the explicit action must not reuse the cached unknown remote.
      yield* registry.resolveHandle({ cwd: stubs.home });
      assert.deepStrictEqual(stubs.calls(), []);
      const handle = yield* Discovery.explicitSourceControlAction(
        registry.resolveHandle({ cwd: stubs.home }),
      );
      assert.strictEqual(handle.context?.provider.kind, SourceControlProviderKind.make("forgejo"));
      assert.strictEqual(handle.context?.provider.baseUrl, "https://git.stub.test");
      assert.include(stubs.calls().join("\n"), "gt auth status --json");
      yield* Discovery.explicitSourceControlAction(registry.discover);
      assert.include(stubs.calls(), "fj version");
      assert.include(stubs.calls(), "fj --host https://fj.stub.test whoami");
    }),
  );
});

it.effect("(c) gt signed in and no usable fj login: passive discovery asks neither", () => {
  const stubs = makeStubs("c", { fjSignedIn: false });
  return withRegistry(stubs, (registry) =>
    Effect.gen(function* () {
      const [item] = yield* registry.discover;
      yield* registry.resolveHandle({ cwd: stubs.home });
      assert.deepStrictEqual(stubs.calls(), []);
      assert.strictEqual(item?.status, "available");
      assert.strictEqual(item?.auth.status, "unknown");
    }),
  );
});
