const { createDocumentImportAdapter } = require('./documentImportAdapter');
export const createDocumentPlatform = () => createDocumentImportAdapter(null);
