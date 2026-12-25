const TABS = ['home', 'ask', 'care', 'learn', 'myCare', 'saved'];
const HOME = { name: 'home' };

function createRouter(catalog) {
  const exists = (records, id) => records.some((record) => record.id === id);
  function valid(route) {
    if (!route || typeof route !== 'object') return false;
    if (['ask', 'keepQuestion', 'documentReview'].includes(route.name)) return route.id === undefined || typeof route.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(route.id);
    if ([...TABS, 'firstAid', 'prepare', 'visitQuestions', 'newThread', 'medications', 'reminders'].includes(route.name)) return route.id === undefined;
    if (['thread', 'visit', 'medication', 'reminder', 'editVisit', 'visitReminder', 'followUpReminder', 'medicationReminder', 'medicationReportForm', 'medicationReport', 'editMedicationReport'].includes(route.name)) return typeof route.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(route.id);
    if (['planVisit', 'medicationForm', 'reminderForm'].includes(route.name)) return route.id === undefined || typeof route.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(route.id);
    if (route.name === 'visitQuestion') return typeof route.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(route.id);
    if (route.name === 'guide') return exists(catalog.guides, route.id);
    if (route.name === 'facility') return exists(catalog.facilities, route.id);
    if (route.name === 'firstAidDetail') return exists(catalog.firstAid, route.id);
    return route.name === 'topic' && ['sleep', 'nutrition', 'mental', 'fitness'].includes(route.id);
  }
  function navigate(history, route, { preserveOrigin = false } = {}) {
    if (!valid(route)) return history;
    const next = route.id === undefined ? { name: route.name } : { name: route.name, id: route.id };
    if (TABS.includes(next.name)) {
      if (next.name === 'ask' && (preserveOrigin || next.id !== undefined)) {
        if (preserveOrigin) return [...history, next];
        const previous = history.findIndex((item) => item.name === next.name && item.id === next.id);
        return previous >= 0 ? history.slice(0, previous + 1) : [...history, next];
      }
      return next.name === 'home' ? [HOME] : [HOME, next];
    }
    // Keep reading loops inside the current answer or checklist journey.
    const readingStart = next.name === 'guide' ? history.map((item) => item.name).lastIndexOf('visitQuestion') + 1
      : next.name === 'visitQuestion' ? history.map((item) => item.name).lastIndexOf('prepare') + 1 : 0;
    const previous = history.findIndex((item, index) => index >= readingStart && item.name === next.name && item.id === next.id);
    return previous >= 0 ? history.slice(0, previous + 1) : [...history, next];
  }
  const back = (history) => history.length > 1 ? history.slice(0, -1) : history;
  // Details after a removed thread belong to the same origin chain. Truncating
  // that chain prevents Back from restoring an orphaned temporary Ask route.
  const retainThreads = (history, ids) => {
    const invalid = history.findIndex((route) => ['thread', 'ask', 'keepQuestion', 'documentReview'].includes(route.name) && route.id !== undefined && !ids.includes(route.id));
    return invalid < 0 ? history : history.slice(0, Math.max(1, invalid));
  };
  const activeTab = (route, history = []) => ['facility', 'guide', 'visitQuestions', 'visitQuestion'].includes(route.name)
    ? [...history].reverse().map((item) => item.name === 'prepare' ? 'saved' : item.name).find((name) => [route.name === 'facility' ? 'care' : 'learn', 'saved', 'myCare', 'ask'].includes(name)) || (route.name === 'facility' ? 'care' : 'learn')
    : ({ guide: 'learn', topic: 'learn', prepare: 'saved', thread: 'myCare', visit: 'myCare', planVisit: 'myCare', newThread: 'myCare', keepQuestion: 'ask', documentReview: 'ask', medications: 'myCare', medication: 'myCare', medicationForm: 'myCare', reminders: 'myCare', reminder: 'myCare', reminderForm: 'myCare', editVisit: 'myCare', visitReminder: 'myCare', followUpReminder: 'myCare', medicationReminder: 'myCare', medicationReportForm: 'myCare', medicationReport: 'myCare', editMedicationReport: 'myCare' }[route.name] || (TABS.includes(route.name) ? route.name : null));
  return { navigate, back, activeTab, retainThreads };
}

module.exports = { TABS, HOME, createRouter };
