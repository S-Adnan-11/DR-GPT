import { Platform } from 'react-native';
const { MAX_WORKSPACE_BYTES } = require('./workspace');

export const FICTIONAL_WORKSPACE_KEY = '@drgpt/fictional-care/v1';

// Browser review contains fictional records. It does not establish native encryption.
export function createWorkspaceAdapter(storage) {
  if (Platform.OS === 'web') return {
    syntheticOnly: true, persistence: 'browser-fictional', encryptionVerified: false,
    async read() {
      const value = await storage.getItem(FICTIONAL_WORKSPACE_KEY);
      if (value !== null && value.length > MAX_WORKSPACE_BYTES) throw Object.assign(new Error('Workspace size limit.'), { code: 'unreadable' });
      return value === null ? null : JSON.parse(value);
    },
    async write(value) { await storage.setItem(FICTIONAL_WORKSPACE_KEY, JSON.stringify(value)); },
  };
  let current = null;
  return {
    syntheticOnly: true, persistence: 'session', encryptionVerified: false,
    async read() { return current === null ? null : JSON.parse(current); },
    async write(value) { current = JSON.stringify(value); },
  };
}
