# Windows build notes

The current beta supports fresh Windows Home, Pro, Enterprise and Education profiles without mandatory EFS. Existing encrypted profiles keep their recovery checks. See [BETA.md](BETA.md) for installation, storage and current limits, and [BUILDING.md](BUILDING.md) for native source-build instructions.

Build on Windows x64 with Node.js 24.24.0 or newer and Git. From the public source directory in PowerShell, run each command in order. Stop if any command fails.

```powershell
npm ci --ignore-scripts
node scripts/prepare-dependency-compat.mjs
npm audit --audit-level=low
node scripts/prepare-electron.mjs
npm run prepare:runtimes
node scripts/prepare-taskbar-icon.mjs
node scripts/prepare-windows-interop.mjs
npm run build
npm test
```

For a manual beta installer, run `node node_modules/electron-builder/cli.js --config scripts/private-beta-installer-config.mjs --win nsis --x64 --publish never`. The resulting per-user Setup is under `release/`. The local update command `npm run package` serves a different purpose.

Native installer and packaged startup checks must use fresh synthetic profiles in an explicitly chosen workspace temporary directory. Never use personal sign-in stores for build or test fixtures. See [scripts/PREPACKAGED-BUILD.md](scripts/PREPACKAGED-BUILD.md) when rebuilding an already prepared, verified package.
