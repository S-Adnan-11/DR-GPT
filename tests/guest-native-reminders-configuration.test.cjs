const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { parseStringPromise } = require('xml2js');
const root = path.resolve(__dirname, '../modules/drgpt-local-reminders/android');
test('dormant local reminders add only a non-exported receiver and no permissions, services or provider SDK', async () => {
  const manifest = (await parseStringPromise(fs.readFileSync(path.join(root, 'src/main/AndroidManifest.xml'), 'utf8'))).manifest;
  assert.equal(manifest['uses-permission'], undefined);
  const application = manifest.application[0]; assert.equal(application.service, undefined); assert.equal(application.provider, undefined);
  assert.equal(application.receiver.length, 1); assert.equal(application.receiver[0].$['android:exported'], 'false'); assert.equal(application.receiver[0]['intent-filter'], undefined);
  const gradle = fs.readFileSync(path.join(root, 'build.gradle'), 'utf8');
  assert.doesNotMatch(gradle, /firebase|messaging|work-runtime|\bimplementation\s+['"]/i);
  const module = fs.readFileSync(path.join(root, 'src/main/java/com/drgpt/reminders/LocalRemindersModule.kt'), 'utf8');
  assert.match(module, /const val QUALIFIED = false/); assert.match(module, /const val BOOT_RECOVERY_QUALIFIED = false/);
});
test('all notification content is fixed generic resources', async () => {
  const resources = (await parseStringPromise(fs.readFileSync(path.join(root, 'src/main/res/values/strings.xml'), 'utf8'))).resources.string;
  assert.equal(resources.find((entry) => entry.$.name === 'drgpt_reminder_title')._, 'Your saved reminder');
  assert.equal(resources.find((entry) => entry.$.name === 'drgpt_reminder_body')._, 'Open DR. GPT to view your plan.');
});
