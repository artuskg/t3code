// @effect-diagnostics nodeBuiltinImport:off -- Node open flags and descriptor stats guard this stock-home read.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { resolveDesktopStateDir } from "./DesktopStatePaths.ts";

const MAX_RUNTIME_BYTES = 64 * 1024;
const { constants } = NodeFS;
// Darwin's <sys/fcntl.h> defines O_NOFOLLOW_ANY, which Node does not export.
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;
const isDarwin = HostProcess.Platform.defaultValue() === "darwin";
const OPEN_FLAGS =
  constants.O_RDONLY |
  // Darwin refuses the combination of both flags. O_NOFOLLOW_ANY covers the leaf too.
  (isDarwin ? DARWIN_O_NOFOLLOW_ANY : (constants.O_NOFOLLOW ?? 0)) |
  (constants.O_NONBLOCK ?? 0) |
  ("O_CLOEXEC" in constants && typeof constants.O_CLOEXEC === "number" ? constants.O_CLOEXEC : 0);

const decodeServicePort = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })) }),
  ),
);

const sameEntry = (before: NodeFS.BigIntStats, after: NodeFS.BigIntStats) =>
  before.dev === after.dev && before.ino === after.ino;

async function readPort(
  homeDirectory: string,
  signal: AbortSignal,
): Promise<Option.Option<number>> {
  // Resolve the supplied home spelling before checking its stock state path for symlinks.
  const home = isDarwin ? await NodeFSP.realpath(homeDirectory) : homeDirectory;
  const stockHome = NodePath.join(home, ".t3");
  const stateDir = resolveDesktopStateDir({
    baseDir: stockHome,
    isDevelopment: false,
    joinPath: NodePath.join,
    t3Home: Option.none(),
  });
  const runtimePath = NodePath.join(stateDir, "server-runtime.json");
  const inspect = (path: string) => {
    signal.throwIfAborted();
    return NodeFSP.lstat(path, { bigint: true });
  };

  const stockBefore = await inspect(stockHome);
  if (!stockBefore.isDirectory()) return Option.none();
  const stateBefore = await inspect(stateDir);
  if (!stateBefore.isDirectory()) return Option.none();
  // This check also covers platforms where no-follow and nonblocking open flags are absent.
  const leafBefore = await inspect(runtimePath);
  if (!leafBefore.isFile()) return Option.none();

  signal.throwIfAborted();
  const file = await NodeFSP.open(runtimePath, OPEN_FLAGS);
  try {
    signal.throwIfAborted();
    const opened = await file.stat({ bigint: true });
    const uid = process.getuid?.();
    if (
      !opened.isFile() ||
      (uid !== undefined && opened.uid !== BigInt(uid)) ||
      opened.size > BigInt(MAX_RUNTIME_BYTES) ||
      !sameEntry(leafBefore, opened)
    ) {
      return Option.none();
    }

    const stockAfter = await inspect(stockHome);
    if (!stockAfter.isDirectory() || !sameEntry(stockBefore, stockAfter)) return Option.none();
    const stateAfter = await inspect(stateDir);
    if (!stateAfter.isDirectory() || !sameEntry(stateBefore, stateAfter)) return Option.none();
    const leafAfter = await inspect(runtimePath);
    if (!leafAfter.isFile() || !sameEntry(leafAfter, opened)) return Option.none();

    const bytes = new Uint8Array(MAX_RUNTIME_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, used);
      if (bytesRead === 0) break;
      used += bytesRead;
    }
    signal.throwIfAborted();
    if (used > MAX_RUNTIME_BYTES) return Option.none();
    const runtime = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used));
    return Option.map(decodeServicePort(runtime), ({ port }) => port);
  } finally {
    // If open or read resolves after the caller's deadline, this still releases the handle.
    await file.close();
  }
}

export const readStockServicePort = Effect.fn("readStockServicePort")((homeDirectory: string) =>
  Effect.promise((signal) => readPort(homeDirectory, signal).catch(() => Option.none())).pipe(
    Effect.timeoutOrElse({ duration: "500 millis", orElse: () => Effect.succeedNone }),
  ),
);
