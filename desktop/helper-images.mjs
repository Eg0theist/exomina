import { MAX_ASSET_BYTES, normalizeLocalImageBytes, validateImageAsset } from './assets.mjs';
import { readWorkspaceInput } from './workspace-file-input.mjs';

/** Called only after the helper's task, context and image references are approved. */
export async function readHelperImages({ image_ids = [], image_paths = [] }, { assets, canReadAsset, resolveTarget }) {
  const images = []; let total = 0;
  const add = image => {
    total += image.bytes;
    if (total > MAX_ASSET_BYTES) throw Error('Helper images must total at most 20 MiB.');
    images.push(image);
  };
  for (const id of image_ids) {
    if (!canReadAsset(id)) throw Error('This image is not available to the current chat.');
    const image = await assets.get(id);
    if (!image) throw Error('This image has not arrived on this device yet.');
    add(image);
  }
  for (const imagePath of image_paths) {
    const {bytes:raw} = await readWorkspaceInput(imagePath,{resolveTarget,maxBytes:MAX_ASSET_BYTES-total});
    const {bytes:buffer} = normalizeLocalImageBytes(raw);
    const { metadata } = validateImageAsset(buffer);
    add({ ...metadata, dataBase64: buffer.toString('base64') });
  }
  return images;
}
