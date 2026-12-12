// Typing-latency benchmark only: a hidden Electron window on the production
// renderer with the synthetic backend, and one theme package enabled through
// the real feature-package code. No app profile, accounts or provider calls.
const {app, BrowserWindow, protocol} = require('electron');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const root = process.env.EXOMINA_BENCH_ROOT;
const out = process.env.EXOMINA_BENCH_DIR;
app.commandLine.appendSwitch('mute-audio');
app.setPath('userData', path.join(out, 'profile'));
protocol.registerSchemesAsPrivileged([
  {scheme: 'exomina-feature', privileges: {standard: true, secure: true, stream: true}}
]);

const load = file => import(pathToFileURL(path.join(root, 'desktop', file)).href);

app.whenReady().then(async () => {
  try {
    const {FeaturePackages} = await load('feature-packages.mjs');
    const {themeMediaResponse} = await load('theme-media.mjs');
    const packages = await new FeaturePackages({
      root: path.join(out, 'features'),
      approve: async () => true,
      getServers: () => [],
      saveServers: async () => {},
      external: {disconnect: async () => {}}
    }).init();
    const preview = await packages.preview(process.env.EXOMINA_BENCH_THEME, 'synthetic');
    await packages.activate(preview.previewId, 'synthetic');
    globalThis.__benchThemes = await packages.themes();
    protocol.handle('exomina-feature', request => themeMediaResponse(packages, request));
    const [width, height] = process.env.EXOMINA_BENCH_SIZE.split('x').map(Number);
    // A hidden window draws only a couple of frames a second, so keypress-to-frame
    // timing needs real frames: offscreen rendering at a steady 60 per second,
    // with nothing shown on screen and no focus taken.
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      show: false,
      webPreferences: {offscreen: true, contextIsolation: true, backgroundThrottling: false}
    });
    // Windows can clamp constructor bounds to the display. Size the hidden
    // window after construction so the benchmark measures the requested layout.
    if (process.platform === 'win32') {
      win.setContentSize(width, height);
    }
    win.webContents.setFrameRate(60);
    await win.loadURL(process.env.EXOMINA_BENCH_URL);
  } catch (error) {
    console.error(error);
    app.exit(2);
  }
});
