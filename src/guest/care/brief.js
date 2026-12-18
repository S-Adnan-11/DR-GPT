function selectedVisitBrief(workspace, visitId, selection = {}) {
  const visit = workspace.visits.find((item) => item.id === visitId);
  if (!visit) throw new Error('This visit is no longer available.');
  const choose = (kind, ids) => {
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error('Review your selected brief items.');
    return ids.map((id) => {
      const record = workspace[kind].find((item) => item.id === id);
      if (!record || record.threadId !== visit.threadId || (record.visitId && record.visitId !== visit.id)) throw new Error('A selected item is outside this visit.');
      return record;
    });
  };
  const questions = choose('questions', selection.questionIds || []), notes = choose('notes', selection.noteIds || []), documents = choose('documents', selection.documentIds || []);
  return {
    title: visit.title, when: visit.when, timeZone: visit.timeZone, facilityId: visit.facilityId,
    notice: 'User-entered preparation. This is not a verified clinical record or a confirmed booking.',
    questions: questions.map((item) => ({ id: item.id, text: item.text, origin: item.origin })),
    notes: notes.map((item) => ({ id: item.id, text: item.text })),
    documents: documents.map((item) => ({ id: item.id, title: item.title, text: item.text, source: 'User-confirmed text' })),
  };
}
function briefText(brief) {
  const lines = [brief.title, brief.notice];
  if (brief.when) lines.push(`${brief.when} (${brief.timeZone})`);
  if (brief.questions.length) lines.push('', 'Questions', ...brief.questions.map((question) => `- ${question.text}${question.origin === 'fictional-assistant' ? ' (fictional suggestion)' : ''}`));
  if (brief.notes.length) lines.push('', 'Selected notes', ...brief.notes.map((note) => note.text));
  for (const document of brief.documents) lines.push('', document.title, document.source, document.text);
  return lines.join('\n');
}
function createBriefExporter({ platform }) {
  let pending = false;
  return { async share(brief, { confirmed = false } = {}) {
    if (!confirmed) throw new Error('Preview the brief and confirm that the selected information will leave the app.');
    if (!platform?.capabilities?.privateTextShare) throw new Error('Sharing is unavailable in this build. Your brief remains available here.');
    if (pending) throw new Error('A share is already open.');
    pending = true; let file;
    try {
      file = await platform.createPrivateTextFile(briefText(brief), { backup: false });
      await platform.shareFile(file, { mimeType: 'text/plain', deliberate: true });
    } finally {
      try { if (file) await platform.remove(file); } finally { pending = false; }
    }
  } };
}
module.exports = { selectedVisitBrief, briefText, createBriefExporter };
