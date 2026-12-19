import { requireOptionalNativeModule } from 'expo-modules-core';
const { createDocumentImportAdapter } = require('./documentImportAdapter');
export const createDocumentPlatform = () => createDocumentImportAdapter(requireOptionalNativeModule('DRGPTDocumentImport'));
