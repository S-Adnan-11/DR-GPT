const path = require('node:path');

const args = process.argv.slice(2);
if (!args.includes('--output-dir')) throw new Error('Provide --output-dir <private-review-directory>. This export contains private review content.');
const root = path.resolve(__dirname, '..');
process.env.DRGPT_BUILD_PROFILE = 'guest';
process.env.EXPO_OFFLINE = '1';
process.env.EXPO_NO_TELEMETRY = '1';
process.env.EXPO_NO_DOTENV = '1';
process.env.CI = '1';
process.chdir(root);
const cli = require.resolve('expo/bin/cli');
process.argv = [process.execPath, cli, 'export', '--platform', 'web', '--max-workers', '1', ...args];
require(cli);
