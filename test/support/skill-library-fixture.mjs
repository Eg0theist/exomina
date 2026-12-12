import {SkillLibrary} from '../../desktop/skill-library.mjs';
import {temporaryDirectory} from './temporary-directory.mjs';

export async function skillLibraryFixture(t, prefix) {
  let library;
  const dir = await temporaryDirectory(t, prefix, {dispose: () => library?.queue});
  async function open(config) {
    // A reopened library owns the same file. Let the previous instance finish first.
    await library?.queue;
    library = await new SkillLibrary({...config, dir}).init();
    return library;
  }
  return {dir, open};
}
