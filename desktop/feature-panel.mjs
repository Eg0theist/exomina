import {createRequire} from 'node:module';
import {featurePanelMarkup} from './feature-panel-markup.mjs';

const require = createRequire(import.meta.url);
// Keep the desktop parser out of the main process startup imports.
export function featurePanelSource(html) {
  return featurePanelMarkup(html, source => require('htmlparser2').parseDocument(source));
}
