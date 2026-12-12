// Native installer and update QA copies programs, rewrites ownership, swaps
// program folders and starts hidden PowerShell coordinators in synthetic
// folders. Security software judges that behaviour by the process tree that
// started it. An R&D step runs inside Exomina's own tree, where a behavioural
// detection quarantines Exomina itself, so these checks run only in the
// owner's adoption runs and packaging.
export function nativeInstallerQaSkip(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return 'Windows only';
  if (env.EXOMINA_RND_STEP === '1') return 'Installer QA runs in owner adoption and packaging, not in R&D steps';
  return false;
}
