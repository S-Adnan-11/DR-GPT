import React, { useRef, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Button, CardLink, Heading, Paragraph, Pill, Subheading, TextLink } from '../components';
import { useStyles } from '../styles';
import { useDraft } from './design';
import { LocalTimeFields } from './LocalTimeFields';
const { selectedLocalTime, timeInputs, timeReviewLabel } = require('./timeInputs');

const eventLabel = (event) => event === 'taken' ? 'You reported taken' : 'You reported skipped';
const utcLabel = (instant) => {
  const date = new Date(instant), milliseconds = date.getUTCMilliseconds();
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }) + (milliseconds ? '.' + String(milliseconds).padStart(3, '0') : '') + ' UTC';
};
function useOperation() {
  const busy = useRef(false), [working, setWorking] = useState(false), [error, setError] = useState('');
  return { working, error, async run(operation) { if (busy.current) return; busy.current = true; setWorking(true); setError(''); try { await operation(); } catch (reason) { setError(reason?.message || 'Your report could not be saved. Your draft is still here.'); } finally { busy.current = false; setWorking(false); } } };
}
function ErrorText({ children }) { const s = useStyles(); return children ? <Text style={[s.text, s.danger]} accessibilityLiveRegion="polite">{children}</Text> : null; }
function Choice({ label, checked, onPress, radio = false }) {
  const s = useStyles();
  return <TouchableOpacity accessibilityRole={radio ? 'radio' : 'checkbox'} accessibilityLabel={label} accessibilityState={{ checked }} aria-checked={checked} onPress={onPress} style={s.checkRow}><Text accessible={false} aria-hidden={true} style={[s.checkbox, radio && { borderRadius: 20 }, checked && s.checked]}>{checked ? '\u2713' : ''}</Text><View style={s.grow}><Paragraph>{label}</Paragraph></View></TouchableOpacity>;
}

export function MedicineReports({ care, medicine, go }) {
  const reports = (care.medicationReports || []).filter((record) => record.medicationId === medicine.id).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  return <><Subheading>Your reports</Subheading><Paragraph muted small>Only events you report and confirm appear here. Reminder delivery does not prove that a medicine was taken or skipped.</Paragraph>{reports.length ? <><Paragraph small muted>Report times below are shown in UTC. The time zone used at entry is not stored.</Paragraph>{reports.map((record) => <CardLink key={record.id} title={eventLabel(record.event)} description={utcLabel(record.occurredAt)} onPress={() => go('medicationReport', record.id)} />)}</> : <Paragraph>No reports for this medicine.</Paragraph>}<Button secondary title="Add a medicine report" onPress={() => go('medicationReportForm', medicine.id)} /></>;
}

export function MedicineReportForm({ care, route, workspace, go }) {
  const editing = route.name === 'editMedicationReport', existing = editing ? (care.medicationReports || []).find((record) => record.id === route.id) : null;
  const medicine = care.medications.find((record) => record.id === (editing ? existing?.medicationId : route.id)), initial = timeInputs(existing?.occurredAt, 'Africa/Lagos'), key = 'medicine-report-' + route.name + '-' + route.id;
  const s = useStyles(), operation = useOperation();
  const [event, setEvent] = useDraft(key + '-event', existing?.event || ''), [date, setDate] = useDraft(key + '-date', initial.date), [zone, setZone] = useDraft(key + '-zone', initial.timeZone), [offset, setOffset] = useDraft(key + '-offset', existing ? initial.offset : ''), [timeChanged, setTimeChanged] = useDraft(key + '-time-changed', false);
  const [review, setReview] = useState(null), [confirmed, setConfirmed] = useState(false);
  function edit(setter, changesTime = false) { return (value) => { setter(value); if (changesTime) setTimeChanged(true); setReview(null); setConfirmed(false); }; }
  if (!medicine || editing && !existing) return <><Heading>Medicine report unavailable</Heading><Paragraph>The linked medicine or report is no longer available.</Paragraph><Button title="Open medicine list" onPress={() => go('medications')} /></>;
  return <>
    <Heading>{editing ? 'Correct your report.' : 'Add your own report.'}</Heading><Paragraph>Medicine: {medicine.name}</Paragraph><Pill>User-reported event</Pill><Paragraph muted>Use fictional details only. Record what you are reporting and when it happened. This does not change your medicine or its instructions.</Paragraph>
    <Subheading>What are you reporting?</Subheading><Choice radio label="I report that I took it" checked={event === 'taken'} onPress={() => edit(setEvent)('taken')} /><Choice radio label="I report that I skipped it" checked={event === 'skipped'} onPress={() => edit(setEvent)('skipped')} />
    <Subheading>When did this happen?</Subheading><Paragraph muted small>Choose a time that has already occurred. The selected location is a viewing zone; only the exact instant is saved.</Paragraph>
    <LocalTimeFields required {...{ date, setDate: edit(setDate, true), zone, setZone: edit(setZone, true), offset, setOffset: edit(setOffset, true) }} />
    <Button secondary title="Review my report" disabled={operation.working} onPress={() => operation.run(async () => {
      if (!['taken', 'skipped'].includes(event)) throw new Error('Choose taken or skipped for your own report.');
      const selected = selectedLocalTime(date, zone, offset);
      if (!selected) throw new Error('Choose the date and time you are reporting.');
      const occurredAt = existing && !timeChanged ? existing.occurredAt : selected;
      if (Date.parse(occurredAt) > Date.now()) throw new Error('Choose a time that has already occurred.');
      setReview({ event, occurredAt, viewingZone: zone }); setConfirmed(false);
    })} /><ErrorText>{operation.error}</ErrorText>
    {review ? <View style={s.confirmation}>
      <Subheading>Check your report</Subheading><Paragraph>Medicine: {medicine.name}</Paragraph><Paragraph>{eventLabel(review.event)}</Paragraph><Paragraph>{timeReviewLabel(review.occurredAt, review.viewingZone)}</Paragraph><Paragraph small>Exact saved instant: {utcLabel(review.occurredAt)}</Paragraph>{Date.parse(review.occurredAt) % 60000 ? <Paragraph small>The existing report keeps its seconds unless you edit the time.</Paragraph> : null}<Paragraph muted small>Your entry zone will not be stored. Saved report views show UTC. This is your report, not proof from a reminder or a verified medicine record.</Paragraph>
      <Choice label="I confirm my reported event and the time it happened" checked={confirmed} onPress={() => setConfirmed(!confirmed)} />
      <Button title={editing ? 'Confirm report correction' : 'Confirm my report'} disabled={!confirmed || operation.working} onPress={() => operation.run(async () => {
        const input = { medicationId: medicine.id, event: review.event, occurredAt: review.occurredAt, confirmed: true };
        const next = editing ? await workspace.updateMedicationReport(existing.id, input) : await workspace.reportMedication(input), selected = existing?.id || next.medicationReports[next.medicationReports.length - 1].id;
        if (editing) { const fields = timeInputs(review.occurredAt, review.viewingZone); setEvent(review.event); setDate(fields.date); setOffset(fields.offset); } else { setEvent(''); setDate(''); setOffset(''); }
        setTimeChanged(false); go('medicationReport', selected);
      })} />
    </View> : null}
    <TextLink title="Back to this medicine" onPress={() => go('medication', medicine.id)} />
  </>;
}

export function MedicineReport({ care, route, workspace, go }) {
  const record = (care.medicationReports || []).find((item) => item.id === route.id), medicine = care.medications.find((item) => item.id === record?.medicationId), s = useStyles(), operation = useOperation(), [remove, setRemove] = useState(false);
  if (!record || !medicine) return <><Heading>Medicine report unavailable</Heading><Button title="Open medicine list" onPress={() => go('medications')} /></>;
  return <><Heading>Your medicine report.</Heading><Paragraph>Medicine: {medicine.name}</Paragraph><Pill>User-reported event</Pill><Subheading>{eventLabel(record.event)}</Subheading><Paragraph>{utcLabel(record.occurredAt)}</Paragraph><Paragraph muted small>Shown in UTC. The time zone used at entry is not stored.</Paragraph><Paragraph>This records what you reported. It does not verify medicine use, change instructions or provide advice about a missed dose.</Paragraph><Paragraph muted small>A reminder being delivered, opened or dismissed does not establish that a medicine was taken or skipped.</Paragraph><Button secondary title="Correct this report" onPress={() => go('editMedicationReport', record.id)} /><TextLink danger title="Remove this report" onPress={() => setRemove(true)} />{remove ? <View style={s.confirmation}><Paragraph>Remove only this report? The medicine record, its other reports and reminder plans will stay.</Paragraph><ErrorText>{operation.error}</ErrorText><Button title="Confirm remove report" disabled={operation.working} onPress={() => operation.run(async () => { await workspace.deleteRecord('medicationReports', record.id); go('medication', medicine.id); })} /><Button secondary title="Keep this report" onPress={() => setRemove(false)} /></View> : null}<TextLink title="Back to this medicine" onPress={() => go('medication', medicine.id)} /></>;
}
