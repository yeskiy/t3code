# Android Build on Windows 11

Native Windows 11 builds work for both debug and release Android Package Kit (APK) files. The Docker container fallback is not necessary.

## Working Method

Run `fork/mobile/Build-Apk.ps1` from a short worktree path such as `E:\t3m`. The script uses two helper files in this folder so no upstream app files change:

- `windows-build.gradle`: moves CMake staging directories to `<Out>\c\<6-hex-id>` and sets `CMAKE_OBJECT_PATH_MAX=245` so Ninja stays under the 260-character Windows path limit. It also routes `expo-updates` resource generation through `create-updates-resources.cjs`.
- `create-updates-resources.cjs`: runs fingerprint generation and manifest generation in sequence, then calls `process.exit(0)` so Metro shutdown does not crash Node on Windows.

`Build-Apk.ps1` sets `JAVA_HOME` and `PATH` only inside its own process. It reads `T3CODE_FORK_JDK` first and falls back to `mise where java@temurin-17`. It does not depend on one Java Development Kit (JDK) patch version. It runs Gradle at `BelowNormal` priority with `--no-daemon`, `--max-workers=8`, `--build-cache`, and `-Pkotlin.compiler.execution.strategy=in-process`.

## Fork Identity

Without `T3CODE_FORK_MOBILE=1` the build is the upstream app. Set these variables before `Build-Apk.ps1` and before Metro.

| Variable                   | Default             | Use                                                                       |
| -------------------------- | ------------------- | ------------------------------------------------------------------------- |
| `T3CODE_FORK_MOBILE`       | off                 | `1` gives the app its own identity and removes every T3 service           |
| `T3CODE_FORK_HUB_URL`      | none, required      | Origin of the hub. The development variant also accepts `http` on this PC |
| `T3CODE_FORK_APP_ID`       | `com.yeskiy.t3fork` | Android package id. The development variant adds `.dev`                   |
| `T3CODE_FORK_APP_NAME`     | `T3 Mobile`         | App name                                                                  |
| `T3CODE_FORK_APP_SCHEME`   | `t3fork`            | Link scheme. The development variant adds `-dev`                          |
| `T3CODE_FORK_VERSION_CODE` | `1`                 | Android version code. It must grow with each release                      |

Set `T3CODE_ANDROID_GOOGLE_SERVICES_FILE` to the `google-services.json` of the Firebase project for the alerts. The prebuild copies it into `apps/mobile/android/app`, which git ignores. Without it, the app works and has no alerts.

The hub must list the link `<scheme>://hub-auth` in `T3_HUB_APP_REDIRECTS`. The development variant uses `t3fork-dev://hub-auth`.

## Emulator on a Busy PC

- `adb push` and `adb reverse` can hang with large data. The emulator reaches the PC at `10.0.2.2`, so open Metro as `http://10.0.2.2:8082`.
- The app accepts an `http` hub only on loopback. Run `toybox nc -s 127.0.0.1 -p 8788 -L toybox nc 10.0.2.2 8788` in the emulator to reach a hub on port 8788.
- Measure media with a release build. The JavaScript cipher needs about 450 ms for 60 KB in a debug bundle on the emulator, and 23 to 74 ms in a release build.
- The emulated Wi-Fi drops from time to time. `adb shell svc wifi disable` keeps the emulator on mobile data.

## Exact Versions

| Component                            | Version                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------- |
| Operating system                     | Microsoft Windows 11 IoT Enterprise LTSC 10.0.26100 (long paths enabled)    |
| JDK 17                               | Eclipse Temurin `17.0.21.1+2` (via `mise where java@temurin-17`)            |
| Node.js                              | `v24.22.2` on PATH (`v26.15.1` in Vite+ fallback)                           |
| Vite+ and pnpm                       | `vp` `1.7.0`, local `vite-plus` `1.9.0`, `pnpm` `12.26.0`                   |
| Expo and React Native                | `expo` `58.0.26`, `react-native` `0.88.1`                                   |
| Gradle and Kotlin                    | Gradle `9.4.1`, Kotlin compiler `2.2.10`                                    |
| Android SDK platforms                | `android-36`, `android-37.0` (`compileSdk` 37, `targetSdk` 36, `minSdk` 24) |
| Android SDK build-tools              | `37.0.0` (also installed: `36.0.0`)                                         |
| Android Native Development Kit (NDK) | `27.1.12297006` (also installed: `30.0.16248370`)                           |
| CMake and Ninja                      | CMake `3.22.1`, Ninja `1.10.2`                                              |

## Commands

1. Install workspace packages in the short worktree:

```powershell
Set-Location E:\t3m
vp i
```

2. Build the `x86_64` debug APK (writes `E:\t3m-out\t3-fork-x86_64-debug.apk`):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File E:\t3m\fork\mobile\Build-Apk.ps1 -Type Debug -Abi x86_64 -Out E:\t3m-out 2>&1 | Tee-Object -FilePath E:\t3m-out\build-debug-x86_64.log
```

3. Build the `arm64-v8a` release APK (writes `E:\t3m-out\t3-fork-arm64-v8a-release.apk`, signed with the Android debug key):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File E:\t3m\fork\mobile\Build-Apk.ps1 -Type Release -Abi arm64-v8a -Out E:\t3m-out 2>&1 | Tee-Object -FilePath E:\t3m-out\build-release-arm64.log
```

Add `-Variant development` for a release build that can use a hub on this PC. It needs no Metro server.

4. Override the JDK folder when `mise` is not used:

```powershell
$env:T3CODE_FORK_JDK = 'C:\path\to\temurin-17'
```

5. Verify package metadata, Application Binary Interface (ABI), and release signature without a device:

```powershell
$bt = "$env:ANDROID_HOME\build-tools\37.0.0"
& "$bt\aapt2.exe" dump badging E:\t3m-out\t3-fork-x86_64-debug.apk
& "$bt\aapt2.exe" dump badging E:\t3m-out\t3-fork-arm64-v8a-release.apk
& "$bt\apksigner.bat" verify --verbose --print-certs E:\t3m-out\t3-fork-arm64-v8a-release.apk
```

## Signed Release

T3's template signs a release with the public debug key, so anyone can build an update for it. `Sign-Apk.ps1` signs again with the own key and refuses a debug certificate. Keep the key and its password file outside the repository, with a backup. Without the key, no update of the installed app is possible.

```powershell
$env:T3CODE_FORK_MOBILE = '1'; $env:T3CODE_FORK_HUB_URL = 'https://<hub>'; $env:T3CODE_FORK_VERSION_CODE = '<number>'
fork\mobile\Build-Apk.ps1 -Type Release -Abi arm64-v8a -Out <folder>
fork\mobile\Sign-Apk.ps1 -Apk <folder>\t3-fork-arm64-v8a-release.apk -Keystore <key file> -PasswordFile <password file> -Out <folder>\t3-mobile.apk
```

`assets/app.config` in the APK still holds T3 names in its iOS part. Android does not read them.

## Build Times

All runs used `BelowNormal` priority on a shared 32-thread PC. Each run executes `expo prebuild --clean` before Gradle.

| Run                                                                           | Variant and ABI     | Cache state                                                    | Wall time | Gradle time | Tasks                                       |
| ----------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------- | --------- | ----------- | ------------------------------------------- |
| First `x86_64` debug build (final flags, cold build cache)                    | Debug `x86_64`      | Warm `~/.gradle` downloads and CMake dir, cold `--build-cache` | 7m 23s    | 7m 20s      | 813 executed, 223 from cache, 36 up-to-date |
| Second `x86_64` debug build (warm)                                            | Debug `x86_64`      | Warm `--build-cache` and `E:\t3m-out\c`                        | 2m 04s    | 2m 01s      | 486 executed, 550 from cache, 36 up-to-date |
| Earlier `x86_64` debug build (before `--max-workers=8` and in-process Kotlin) | Debug `x86_64`      | Warm `~/.gradle`, cold `E:\t3m-out\c` for `:app`               | 5m 06s    | 5m 01s      | 1036 executed, 36 up-to-date                |
| Full `arm64-v8a` release build                                                | Release `arm64-v8a` | Warm `~/.gradle` and `E:\t3m-out\c`, no `--build-cache`        | 10m 19s   | 10m 13s     | 1882 executed, 36 up-to-date                |

## Disk Space Used

| Path                                          | Size        | Contents                                                               |
| --------------------------------------------- | ----------- | ---------------------------------------------------------------------- |
| `E:\t3m-out` (total)                          | 1964.8 MiB  | Both APKs, build logs, and `E:\t3m-out\c`                              |
| `E:\t3m-out\c`                                | 1690.5 MiB  | Relocated CMake and Ninja staging directories for both ABIs            |
| `E:\t3m-out\t3-fork-x86_64-debug.apk`         | 162.4 MiB   | `x86_64` debug APK (170,288,788 bytes)                                 |
| `E:\t3m-out\t3-fork-arm64-v8a-release.apk`    | 106.75 MiB  | `arm64-v8a` release APK (111,939,806 bytes)                            |
| `E:\t3m\apps\mobile\android`                  | 1692.0 MiB  | Generated Android project and Gradle intermediates from the last build |
| `C:\Users\eqwer\.gradle`                      | 10227.1 MiB | User Gradle wrapper, downloaded artifacts, transforms, and caches      |
| `C:\Users\eqwer\.gradle\caches\build-cache-1` | 74.8 MiB    | Local Gradle build cache entries                                       |

## Problems and Fixes

| Problem                                                                                                 | Exact error                                                                                                                                                                                                                                                                                                     | Fix                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ninja fails on long pnpm CMake paths in native libraries and `:app`                                     | `ninja: error: mkdir(CMakeFiles/rnscreens.dir/E_/t3m/node_modules/.pnpm/...): No such file or directory` and `ninja: error: Stat(rnreanimated_autolinked_build/.../ComponentDescriptors.cpp.o): Filename longer than 260 characters`                                                                            | `windows-build.gradle` moves `externalNativeBuild.cmake.buildStagingDirectory` to `<Out>\c\<6-hex-id>` for every CMake subproject and for `:app` (`com.facebook.react`), and passes `-DCMAKE_OBJECT_PATH_MAX=245` so CMake hashes long object paths below 260 characters. |
| `CMAKE_OBJECT_PATH_MAX=220` is too small for `RelWithDebInfo` plus `arm64-v8a`                          | `The object file directory ... has 154 characters. The maximum full path to an object file is 220 characters` followed by `Filename longer than 260 characters` in `:app:buildCMakeRelWithDebInfo[arm64-v8a]`                                                                                                   | Shortened staging ids from 8 hex characters to 6 hex characters and raised the cap to `CMAKE_OBJECT_PATH_MAX=245`. Every hashed path stays at or below 245 characters and below Windows `MAX_PATH`.                                                                       |
| Gradle single-use daemon disconnects under full 32-core parallel load                                   | `Gradle build daemon disappeared unexpectedly` with `Connection reset by peer` in daemon log during parallel release CMake and Metro work                                                                                                                                                                       | Added `--max-workers=8` in `Build-Apk.ps1`.                                                                                                                                                                                                                               |
| `:app:createReleaseUpdatesResources` crashes Node on Windows                                            | `Process 'command 'cmd'' finished with non-zero exit value -1073741819 (NTSTATUS 0xC0000005)` (exit code `5` on Node `v26.15.1`). `expo-updates` runs `createManifestForBuildAsync` and `createFingerprintForBuildAsync` with `Promise.all` and leaves `server.end()` unawaited, crashing during Metro teardown | `windows-build.gradle` replaces the decorated `CreateUpdatesResourcesTask` action to run `create-updates-resources.cjs`, which generates `fingerprint` first, then `app.manifest`, and exits cleanly with `process.exit(0)`.                                              |
| Persistent Kotlin compiler daemon hangs over Remote Method Invocation (RMI) across `--no-daemon` builds | Gradle workers block in `GradleKotlinCompilerWork.incrementalCompilationWithDaemon` waiting on `127.0.0.1` RMI socket to `KotlinCompileDaemon`                                                                                                                                                                  | Added `'-Pkotlin.compiler.execution.strategy=in-process'` (quoted for PowerShell) in `Build-Apk.ps1` so Kotlin compiles inside the Gradle process and leaves no background daemon behind.                                                                                 |
| PowerShell pipeline breaks `mise` exit code and unquoted dotted Gradle flags                            | `mise where java@temurin-17 \| Select-Object -First 1` cleared `$LASTEXITCODE`; unquoted `-Pkotlin.compiler.execution.strategy=in-process` split into a task name `.compiler.execution.strategy=in-process`                                                                                                     | Captured `mise` output as an array without `Select-Object -First 1` and single-quoted `'-Pkotlin.compiler.execution.strategy=in-process'`.                                                                                                                                |
| Non-blocking `postinstall` warning for iOS math assets                                                  | `[react-native-enriched-markdown] WARNING: vendor-ratex failed. iOS math rendering may not work.` because `unzip` is not on Windows PATH                                                                                                                                                                        | No action needed for Android. Tree-sitter grammars for Android installed cleanly.                                                                                                                                                                                         |
