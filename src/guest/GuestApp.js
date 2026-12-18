import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StatusBar, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { startupError, assertGuestMode, developmentBuild } from './runtime';
import { Learn, Guide, FirstAid, FirstAidDetail, Care, Facility, Prepare, Saved, Topic } from './screens';
import { useStyles } from './styles';
import { Notice } from './components';
import { ThemeProvider, DraftProvider, useDesign } from './care/design';
import { Today, Conversation, KeepQuestion, MyCare, NewThread, Thread, PlanVisit, Visit, DocumentReview } from './care/CareScreens';
import { VisitQuestions, VisitQuestion } from './VisitQuestionScreens';
import { Medications, MedicationForm, Medication, Reminders, ReminderForm, Reminder, EditVisit } from './care/MedicationReminderScreens';
import { MedicineReportForm, MedicineReport } from './care/MedicineReportScreens';
import { createReminderPlatform } from '../platform/reminders';
import { createWorkspaceAdapter } from './care/workspaceAdapter';
const { createGuestStore } = require('./store');
const { createWorkspace } = require('./care/workspace');
const { createReminderCoordinator } = require('./care/reminders');
const { createConversation } = require('./care/conversation');
const { createRouter, HOME } = require('./router');
const catalog = require('../catalog/guestCatalog');
const router = createRouter(catalog);
const screens = { medicationReportForm: MedicineReportForm, editMedicationReport: MedicineReportForm, medicationReport: MedicineReport, medications: Medications, medicationForm: MedicationForm, medication: Medication, reminders: Reminders, reminderForm: ReminderForm, visitReminder: ReminderForm, followUpReminder: ReminderForm, medicationReminder: ReminderForm, reminder: Reminder, editVisit: EditVisit, home: Today, ask: Conversation, myCare: MyCare, thread: Thread, visit: Visit, planVisit: PlanVisit, newThread: NewThread, keepQuestion: KeepQuestion, documentReview: DocumentReview, learn: Learn, guide: Guide, firstAid: FirstAid, firstAidDetail: FirstAidDetail, care: Care, facility: Facility, prepare: Prepare, saved: Saved, topic: Topic, visitQuestions: VisitQuestions, visitQuestion: VisitQuestion };
const tabs = [['home', 'Today', '\u2302'], ['ask', 'Ask', '\u2727'], ['care', 'Find care', '\u2316'], ['learn', 'Learn', '\u2261'], ['myCare', 'My care', '\u2661']];

function GuestRoot() {
  const s = useStyles();
  const [history, setHistory] = useState([HOME]);
  const [saved, setSaved] = useState(null), [busy, setBusy] = useState(false), [feedback, setFeedback] = useState('');
  const [guideQuery, setGuideQuery] = useState(''), [guideCategory, setGuideCategory] = useState(''), [showLegacy, setShowLegacy] = useState(false);
  const [filters, setFilters] = useState({ query: '', area: '', facilityType: '', service: '' });
  const [askDraft, setAskDraft] = useState(''), [proposal, setProposal] = useState(null);
  const store = useMemo(() => createGuestStore({ storage: AsyncStorage, catalog, assertEnabled: assertGuestMode }), []);
  const workspace = useMemo(() => createWorkspace({ adapter: createWorkspaceAdapter(AsyncStorage), catalog }), []);
  const reminderPlatform = useMemo(() => createReminderPlatform(), []);
  const reminderCoordinator = useMemo(() => createReminderCoordinator({ storage: workspace.reminderStorage, platform: reminderPlatform }), [workspace, reminderPlatform]);
  const conversation = useMemo(() => createConversation({ catalog }), []);
  const [care, setCare] = useState(() => workspace.snapshot()), [chat, setChat] = useState(() => conversation.state());
  const { fontScale, width } = useWindowDimensions();
  const scroll = useRef(null), route = history[history.length - 1], Screen = screens[route.name];
  const routeRef = useRef(route); routeRef.current = route;
  const active = router.activeTab(route, history), activeName = active === 'saved' ? 'myCare' : active;

  useEffect(() => {
    let mounted = true;
    store.load().then((value) => { if (mounted) setSaved(value); });
    const unsubscribeCare = workspace.subscribe((value) => { if (mounted) setCare(value); });
    const unsubscribeChat = conversation.subscribe((value) => { if (mounted) setChat(value); });
    workspace.load().then(() => reminderCoordinator.reconcile()).catch(() => { if (mounted) setFeedback('Device reminders could not be checked. Your saved plans are still available.'); });
    const resume = AppState.addEventListener('change', (state) => { if (state === 'active') syncReminders(); });
    return () => { mounted = false; unsubscribeCare(); unsubscribeChat(); resume.remove(); conversation.cancel(); workspace.close?.().catch(() => {}); };
  }, [store, workspace, conversation, reminderCoordinator]);
  async function syncReminders(requestPermission = false) {
    try { if (requestPermission) await reminderPlatform.requestPermission(); return await reminderCoordinator.reconcile(); }
    catch { setFeedback('The plan is saved, but device reminders could not be confirmed. Reopen Reminders to check.'); return []; }
  }
  function invalidatePending() { if (conversation.state().status === 'pending') conversation.cancel(); }
  function back() { Keyboard.dismiss(); invalidatePending(); setFeedback(''); setHistory((value) => router.back(value)); }
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (Keyboard.isVisible?.()) { Keyboard.dismiss(); return true; }
      if (history.length === 1) return false;
      back(); return true;
    });
    return () => subscription.remove();
  }, [history, conversation]);
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [route.name, route.id]);

  function go(name, id) { Keyboard.dismiss(); invalidatePending(); setFeedback(''); setHistory((value) => router.navigate(value, id === undefined ? { name } : { name, id })); }
  function askAbout(id) {
    const accepted = conversation.setContext({ guideIds: [id], selectedExcerpts: [] });
    if (accepted === false) { setFeedback('This guide is unavailable as conversation context. You can keep reading.'); return; }
    Keyboard.dismiss(); setFeedback('');
    setHistory((value) => router.navigate(value, { name: 'ask' }, { preserveOrigin: true }));
  }
  async function sendQuestion() {
    const question = askDraft.trim();
    if (!question || conversation.state().status === 'pending') return;
    if (routeRef.current.name !== 'ask') go('ask');
    try { const result = conversation.send(question); if (conversation.state().status === 'pending') setAskDraft(''); await result; }
    catch { setFeedback('The fictional response could not be prepared. Your guides and plans are still here.'); }
  }
  function revealAnswer(y) { if (routeRef.current.name === 'ask') scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false }); }
  function keepQuestion(value) { setProposal({ ...value }); go('keepQuestion'); }
  async function update(operation, ...args) {
    setBusy(true);
    try {
      const next = await store[operation](...args); setSaved(next);
      setFeedback(next.status === 'session' ? 'Device storage is unavailable. Changes last only while this app stays open.' : operation === 'clearSaved' ? 'Saved guides and facilities cleared.' : operation === 'clearChecklist' ? 'Checklist cleared.' : operation === 'removeUnavailableFacilities' ? 'Unavailable saved facilities removed.' : operation === 'removeUnavailableGuides' ? 'Unavailable saved guides removed.' : 'Updated on this device.');
    } catch { setFeedback('Unable to update saved items. You can keep reading and try again.'); }
    finally { setBusy(false); }
  }

  return <KeyboardAvoidingView style={s.shell} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <View style={s.header}>
      <View style={s.headerRow}><TouchableOpacity accessibilityRole="button" accessibilityLabel="DR. GPT home" onPress={() => go('home')} style={s.brand}><Text accessible={false} allowFontScaling={false} style={s.brandMark}>+</Text><Text style={s.brandText}>DR. GPT</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" onPress={() => go('firstAid')} style={s.aidAction}><Text style={s.aidText}>First aid</Text></TouchableOpacity></View>
      <Text style={s.privateLabel}>{developmentBuild() ? 'Fictional data only · Private development' : 'Fictional data only · Private offline practice'}</Text>
      {history.length > 1 ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" style={s.back} onPress={back}><Text style={s.backText}>Back</Text></TouchableOpacity> : null}
    </View>
    <ScrollView ref={scroll} testID="guest-content" style={s.scroll} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {saved?.status === 'unreadable' ? <Notice>Saved items could not be read. You can continue and save again.</Notice> : null}
      {saved?.status === 'session' ? <Notice>Device storage is unavailable. Changes last only while this app stays open.</Notice> : null}
      {care.status === 'session' ? <Notice info>Fictional care plans last only while this app stays open. Your existing saved guides are kept separately.</Notice> : null}
      {care.error ? <Notice>{care.error}</Notice> : null}
      {feedback ? <Text accessibilityLiveRegion="polite" style={s.feedback}>{feedback}</Text> : null}
      <Screen key={route.name + ':' + (route.id || '')} {...{ catalog, go, route, saved, busy, update, filters, setFilters, guideQuery, setGuideQuery, guideCategory, setGuideCategory, showLegacy, setShowLegacy, workspace, care, chat, conversation, askDraft, setAskDraft, sendQuestion, askAbout, keepQuestion, proposal, revealAnswer, reminderPlatform, syncReminders }} clearProposal={() => setProposal(null)} />
    </ScrollView>
    <View accessibilityRole="tablist" style={s.nav}>{tabs.map(([name, label, symbol]) => <TouchableOpacity key={name} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: activeName === name }} aria-selected={activeName === name} onPress={() => go(name)} style={[s.tab, { width: fontScale > 1.4 || width < 360 ? '33.333%' : '20%' }]}><View style={[s.tabInner, activeName === name && s.activeTab]}><Text accessible={false} allowFontScaling={false} style={[s.tabIcon, activeName === name && s.activeText]}>{symbol}</Text><Text style={[s.tabText, activeName === name && s.activeText]}>{label}</Text></View></TouchableOpacity>)}</View>
  </KeyboardAvoidingView>;
}
function AppSurface() {
  const error = startupError(), s = useStyles(), { colors, scheme } = useDesign();
  return <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={s.safe}><StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />{error ? <View style={s.content}><Text accessibilityRole="header" style={s.h1}>Test configuration unavailable</Text><Text style={s.text}>{error}</Text></View> : <GuestRoot />}</SafeAreaView>;
}
export default function GuestApp() {
  return <SafeAreaProvider initialMetrics={initialWindowMetrics}><ThemeProvider><DraftProvider><AppSurface /></DraftProvider></ThemeProvider></SafeAreaProvider>;
}
