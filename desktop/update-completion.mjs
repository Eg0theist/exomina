import {releaseIsNewer} from './public-updates.mjs';

// Reply completion and installation are separate events. Persist the exact
// approved build, then compare it with the fresh running stamp on a later turn.
// This receipt never authorizes a restart or marks unrelated follow-ups done.
function supersededReceipt(messages, index, installed) {
  const receipt = messages[index]?.pendingUpdate;
  if (receipt?.status !== 'restart-approved') return null;
  const buildId = typeof receipt.buildId === 'string' && receipt.buildId ? receipt.buildId : null;
  if (buildId && installed?.id === buildId) return null;
  if (installed?.id && typeof installed.version === 'string'
      && typeof receipt.version === 'string') {
    const version = installed.version.trim();
    const approvedVersion = receipt.version.trim();
    // A customized install can admit updates against a different official baseline.
    const compareBuildTimes = buildId && typeof installed.builtAt === 'string'
      && typeof receipt.builtAt === 'string'
      && (!installed.officialVersion || installed.officialVersion === version);
    const running = {
      id: installed.id, version,
      builtAt: compareBuildTimes ? installed.builtAt : undefined,
    };
    const approved = {
      id: buildId, version: approvedVersion,
      builtAt: compareBuildTimes ? receipt.builtAt : undefined,
    };
    if (approvedVersion && releaseIsNewer(running, approved)) {
      return {
        reason: 'Superseded by newer installed build',
        supersededBy: installed.id, supersededVersion: installed.version,
      };
    }
  }
  for (let j = index + 1; j < messages.length; j++) {
    const other = messages[j]?.pendingUpdate;
    const otherBuild = typeof other?.buildId === 'string' && other.buildId ? other.buildId : null;
    if (!otherBuild || otherBuild === buildId) continue;
    if (other.status === 'installed-verified') {
      return { reason: 'Superseded by a later verified update', supersededBy: otherBuild, supersededVersion: other.version || null };
    }
    if (other.status === 'restart-approved' && installed?.id && otherBuild === installed.id) {
      return { reason: 'Superseded by a later approved build now running', supersededBy: installed.id, supersededVersion: installed.version || other.version || null };
    }
  }
  return null;
}

export function pendingUpdateReceipt(build, now = new Date()) {
  const receipt = {
    buildId: build.id, version: build.version || null,
    status: 'restart-approved', at: now.toISOString(),
  };
  if (typeof build.builtAt === 'string' && Number.isFinite(Date.parse(build.builtAt))) {
    receipt.builtAt = build.builtAt;
  }
  return receipt;
}

// A restart approval names the exact build that was waiting when it was given.
// If another build is staged afterwards, by any chat, the installer refuses the
// old approval at launch, so it must never be reported as covering the new one.
export function restartApprovalCovers(approval, {buildId, releaseId} = {}) {
  if(!approval||(!buildId&&!releaseId))return false;
  if(buildId&&approval.buildId!==buildId)return false;
  if(releaseId&&approval.releaseId!==releaseId)return false;
  return true;
}

export function cancelUpdateReceipt(message, reason, now = new Date()) {
  if(message?.pendingUpdate?.status!=='restart-approved')return false;
  Object.assign(message.pendingUpdate,{status:'restart-cancelled',reason,at:now.toISOString()});
  return true;
}

export function settleUpdateReceipts(messages, mark) {
  if(mark?.checkedBy!=='exomina'||mark.kind!=='update_installed'||mark.status!=='verified'||!mark.observed?.buildId)return false;
  let changed=false;
  for(const message of messages){
    const receipt=message.pendingUpdate;
    if(receipt?.status!=='restart-approved'||receipt.buildId!==mark.observed.buildId)continue;
    Object.assign(receipt,{status:'installed-verified',verifiedAt:mark.at,markId:mark.id});changed=true;
  }
  return changed;
}

// Retire historical restart-approved receipts that have been superseded by a
// newer running build or a later verified update in the same chat.
// Never marks an old receipt installed-verified; it records restart-superseded.
export function pruneSupersededUpdateReceipts(messages, installed, now = new Date()) {
  if (!Array.isArray(messages)) return false;
  let changed = false;
  const at = now instanceof Date ? now.toISOString() : String(now);
  for (let i = 0; i < messages.length; i++) {
    const info = supersededReceipt(messages, i, installed);
    if (!info) continue;
    Object.assign(messages[i].pendingUpdate, {
      status: 'restart-superseded',
      reason: info.reason,
      supersededBy: info.supersededBy,
      supersededVersion: info.supersededVersion,
      supersededAt: at,
    });
    changed = true;
  }
  return changed;
}

export function updateCompletionContext(messages, installed) {
  if (!Array.isArray(messages)) return '';
  const pending = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message?.pendingUpdate?.status !== 'restart-approved') continue;
    if (supersededReceipt(messages, i, installed)) continue;
    pending.push(message);
  }
  if(!pending.length)return '';
  const rows=pending.slice(-5).map(message=>{
    const receipt=message.pendingUpdate;
    return {messageId:message.id,approvedBuild:receipt.buildId,version:receipt.version,
      runningBuild:installed?.id||null,
      status:typeof receipt.buildId==='string'&&receipt.buildId&&installed?.id===receipt.buildId?'running-approved-build':'installation-unverified'};
  });
  return '\nHost update completion checkpoint (fresh running build stamp, not a historical installation claim):\n'+JSON.stringify(rows)+'\nFor a matching build, verify the installed outcome before reporting it and resolve only the associated installation work. For a different or unavailable build, inspect update status; do not repackage or request restart automatically. An approved restart needs the current reply to finish before installation can happen.\n';
}
