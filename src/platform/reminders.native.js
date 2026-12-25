import { requireOptionalNativeModule } from 'expo-modules-core';
const { createReminderNativeAdapter } = require('./reminderNativeAdapter');
export const createReminderPlatform = () => createReminderNativeAdapter(requireOptionalNativeModule('DRGPTLocalReminders'));
