// Shared by the editor and host. Only adapters with a restricted host-tool path
// may run unattended. Missing subscription data never changes the budget mode.
import {getProvider} from './provider-catalog.mjs';
import {isLocalEndpoint} from './api-endpoint.mjs';

export function rndProviderMode(id) {
  const provider = getProvider(id);
  if (!provider) return null;
  if (provider.mode === 'api') return 'api';
  if (['codex', 'claude', 'antigravity', 'muse-code'].includes(id)) return 'reserve';
  if (id === 'grok') return 'steps';
  return null;
}

export const rndStepLimited = id => ['api', 'steps'].includes(rndProviderMode(id));

export function rndSelectable(connection) {
  if (!connection?.connected || connection.available === false || connection.supportsTools === false) return false;
  const mode = rndProviderMode(connection.id);
  if (mode !== 'api') return !!mode;
  return !!connection.model && !!connection.rndConnectionId &&
    (!getProvider(connection.id).configurableEndpoint || connection.supportsTools === true);
}

export function rndConnectionIssue(spec, connection) {
  if (connection?.id !== spec.provider || !rndSelectable(connection)) {
    return 'Choose a connected AI with tool support enabled for R&D.';
  }
  if (rndProviderMode(spec.provider) !== 'api') return '';
  if (spec.connectionId !== connection.rndConnectionId || spec.model !== connection.model) {
    return 'The R&D connection or model changed. Review it and save the brief again.';
  }
  if (!isLocalEndpoint(connection.baseUrl) && spec.allowPaidApi !== true) {
    return 'Confirm hosted API costs and data sharing for this R&D brief.';
  }
  return '';
}
