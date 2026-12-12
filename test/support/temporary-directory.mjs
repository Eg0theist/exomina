import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

/** Register disposal before fixture setup can fail. Release handles first. */
export async function temporaryDirectory(t, prefix, {dispose = async () => {}} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => {
    await dispose();
    await rm(directory, {recursive: true, force: true, maxRetries: 0});
  });
  return directory;
}
