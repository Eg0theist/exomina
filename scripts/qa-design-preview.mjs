import path from 'node:path';
import {createRenderedQaOutput, finishRenderedQaMatrix} from './qa-rendered-output.mjs';

export async function runQaPreview({
  root, prefix, destination, reportName, route = '/preview.html', plugins, report,
}, runCases) {
  const run = await createRenderedQaOutput(prefix, {destination, reportName});
  report.output = run.output;
  let server, app, page, failure;
  try {
    const {createServer} = await import('vite');
    server = await createServer({
      root, configLoader: 'native', cacheDir: path.join(run.scratch, 'vite-cache'),
      logLevel: 'error', server: {host: '127.0.0.1', port: 0, hmr: false}, plugins,
    });
    try {
      await server.listen();
    } catch (error) {
      // createServer may still own watchers if listen fails.
      throw new Error('Could not start the QA preview: ' + error.message, {cause: error});
    }
    const port = server.httpServer.address().port;
    const env = {
      ...process.env,
      EXOMINA_DESIGN_QA_URL: 'http://127.0.0.1:' + port + route,
      EXOMINA_DESIGN_QA_DIR: run.scratch,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const {_electron} = await import('playwright');
    app = await _electron.launch({
      args: [path.join(root, 'scripts', 'qa-design-main.cjs')], cwd: root, env, timeout: 30000,
    });
    page = await app.firstWindow();
    await runCases({page, output: run.output});
  } catch (error) {
    failure = error;
  }
  return finishRenderedQaMatrix(run, report, {
    app, page, server, failure, closeTimeoutMs: 10000,
  });
}
