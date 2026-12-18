import { createNativeWorkspaceAdapter } from '../../platform/workspace';
const { validateWorkspace } = require('./workspace');

export function createWorkspaceAdapter() {
  // The native adapter verifies its compiled cipher and protected key before writes.
  return createNativeWorkspaceAdapter({ validate: validateWorkspace, dataMode: 'synthetic' });
}
