const assert = require("node:assert");
const { createRequire } = require("node:module");
const path = require("node:path");

// Runs expo-updates resource steps in sequence and exits before Metro teardown crashes on Windows.
async function main() {
  const [, , platform, projectRootArg, destinationDir, mode, entryFileArg, envMode] = process.argv;
  assert(platform === "ios" || platform === "android", `Unsupported platform: ${platform}`);
  assert(projectRootArg, "Must provide a valid project root");
  assert(destinationDir, "Must provide a valid destination directory");
  assert(mode === "all" || mode === "only-fingerprint", `Unsupported mode: ${mode}`);

  const appRequire = createRequire(path.join(projectRootArg, "package.json"));
  const updatesDir = path.dirname(appRequire.resolve("expo-updates/package.json"));
  const updatesRequire = createRequire(path.join(updatesDir, "package.json"));
  const { getOriginalEnv, loadProjectEnv, logLoadedEnv } = updatesRequire("@expo/env");
  const { findUpProjectRoot } = updatesRequire("./utils/build/findUpProjectRoot");
  const { createFingerprintForBuildAsync } = updatesRequire(
    "./utils/build/createFingerprintForBuildAsync",
  );
  const { createManifestForBuildAsync } = updatesRequire(
    "./utils/build/createManifestForBuildAsync",
  );

  const projectRoot = findUpProjectRoot(projectRootArg);
  assert(projectRoot, "Must provide a valid project root");

  process.env = getOriginalEnv();
  logLoadedEnv(loadProjectEnv(projectRoot, { mode: envMode }));

  await createFingerprintForBuildAsync(platform, projectRoot, destinationDir);
  if (mode === "all") {
    await createManifestForBuildAsync(platform, projectRoot, destinationDir, entryFileArg);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
