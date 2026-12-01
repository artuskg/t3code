// @effect-diagnostics nodeBuiltinImport:off -- Swap the fixture directory at the native open boundary.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as NodeFSP from "node:fs/promises";
import { vi } from "vite-plus/test";

import { readStockServicePort } from "./DesktopStockServiceRuntime.ts";

vi.mock("node:fs/promises", { spy: true });

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "refuses to open a stock record if userdata becomes a symlink after validation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const userdata = path.join(home, ".t3", "userdata");
      const runtime = path.join(userdata, "server-runtime.json");
      const moved = path.join(home, "moved-userdata");
      yield* fs.makeDirectory(userdata, { recursive: true });
      yield* fs.writeFileString(runtime, '{"port":47701}');
      expect(yield* readStockServicePort(home)).toEqual(Option.some(47701));

      const native = yield* Effect.promise(() =>
        vi.importActual<typeof NodeFSP>("node:fs/promises"),
      );
      let openError: unknown;
      using open = vi
        .spyOn(NodeFSP, "open")
        .mockClear()
        .mockImplementationOnce(async (...args) => {
          await native.rename(userdata, moved);
          await native.symlink(moved, userdata);
          try {
            return await native.open(...args);
          } catch (error) {
            openError = error;
            throw error;
          }
        });

      expect(yield* readStockServicePort(home)).toEqual(Option.none());
      expect(open).toHaveBeenCalledExactlyOnceWith(runtime, expect.any(Number));
      // The original inode is still reachable, but even opening it through the new link is unsafe.
      expect(openError).toMatchObject({ code: "ELOOP" });
    }).pipe(Effect.provide(NodeServices.layer)),
);
