const TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 4_000_000;
const aborted = () => Object.assign(new Error('Document import cancelled.'), { code: 'cancelled' });
let sequence = 0;

function createDocumentImportAdapter(nativeModule, { id = () => `document-${Date.now().toString(36)}-${++sequence}` } = {}) {
  let nativeCapabilities;
  try { nativeCapabilities = nativeModule?.capabilities(); } catch { nativeCapabilities = null; }
  const available = nativeCapabilities?.apiVersion === 1 && typeof nativeModule?.begin === 'function';
  const handles = new Map(), pages = new Map(), types = new Map();
  function handleFor(value) {
    const handle = handles.get(value?.id);
    if (!handle || handle !== value) throw new Error('This document session is unavailable.');
    return handle;
  }
  async function call(handle, signal, method, ...args) {
    if (signal?.aborted) { nativeModule.cancel(handle.id); throw aborted(); }
    const cancel = () => nativeModule.cancel(handle.id);
    signal?.addEventListener('abort', cancel, { once: true });
    try { const result = await nativeModule[method](handle.id, ...args); if (signal?.aborted) throw aborted(); return result; }
    finally { signal?.removeEventListener('abort', cancel); }
  }
  return {
    capabilities: Object.freeze({ offlineOCR: available && nativeCapabilities.offlineOCR === true, isolatedPDF: available && nativeCapabilities.isolatedPDF === true }),
    async open(file, { signal, maximumBytes = MAX_BYTES, backup = false } = {}) {
      if (!available || backup !== false || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES || !file || !TYPES.has(file.type) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > maximumBytes || typeof file.uri !== 'string' || !/^(?:file|content):\/\//.test(file.uri)) throw new Error('Choose a supported local document up to 10 MiB.');
      const handle = Object.freeze({ id: id() });
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(handle.id) || handles.size || signal?.aborted || nativeModule.begin(handle.id) !== true) throw new Error('Document session could not be created.');
      handles.set(handle.id, handle); types.set(handle.id, file.type);
      try {
        const result = await call(handle, signal, 'openAsync', file.uri, file.type, file.size);
        if (result?.id !== handle.id || result.type !== file.type) throw new Error('The local document type could not be confirmed.');
        return handle;
      } catch (error) { handles.delete(handle.id); types.delete(handle.id); try { nativeModule.cancel(handle.id); await nativeModule.removeAsync(handle.id); } catch {} throw error; }
    },
    async inspect(value, { signal } = {}) {
      const handle = handleFor(value), info = await call(handle, signal, 'inspectAsync');
      if (!TYPES.has(info?.type) || info.type !== types.get(handle.id) || !Number.isInteger(info.pages) || info.pages < 1 || info.pages > 10 || info.encrypted !== false) throw new Error('This document type or page count is unsupported.');
      return Object.freeze({ ...info });
    },
    async render(value, page, { signal, maximumPixels = MAX_PIXELS, isolated } = {}) {
      const handle = handleFor(value);
      if (!Number.isInteger(page) || page < 0 || page >= 10 || !Number.isInteger(maximumPixels) || maximumPixels < 1 || maximumPixels > MAX_PIXELS || types.get(handle.id) === 'application/pdf' && isolated !== true) throw new Error('Choose a supported document page.');
      const result = await call(handle, signal, 'renderAsync', page, maximumPixels);
      if (result?.id !== handle.id || typeof result.pageId !== 'string' || !Number.isSafeInteger(result.width) || !Number.isSafeInteger(result.height) || result.width < 1 || result.height < 1 || result.width * result.height > maximumPixels) throw new Error('The page exceeds supported bounds.');
      const rendered = Object.freeze({ ...result }); pages.set(rendered, handle); return rendered;
    },
    async recognize(rendered, { signal, bundledModel } = {}) {
      const handle = pages.get(rendered);
      if (!handle || bundledModel !== true || nativeCapabilities.offlineOCR !== true) throw new Error('Local OCR is not qualified in this build.');
      return call(handleFor(handle), signal, 'recognizeAsync', rendered.pageId);
    },
    async closePage(rendered) {
      const handle = pages.get(rendered); if (!handle) return;
      pages.delete(rendered); await nativeModule.closePageAsync(handle.id, rendered.pageId);
    },
    async remove(value) {
      const handle = handles.get(value?.id); if (!handle || handle !== value) return;
      handles.delete(handle.id); types.delete(handle.id); for (const [page, owner] of pages) if (owner === handle) pages.delete(page);
      nativeModule.cancel(handle.id); await nativeModule.removeAsync(handle.id);
    },
  };
}
module.exports = { createDocumentImportAdapter };
