/** A request succeeds only after Electron acknowledges the clipboard write. */
export async function copyBrowserConnectionCode(code, { clipboard }) {
  if (!code) throw Error('Create a browser connection code first.');
  await clipboard.writeText(code);
  return {};
}
