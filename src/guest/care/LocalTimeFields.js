import React, { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { Paragraph, TextLink } from '../components';
import { useStyles } from '../styles';
import { useDesign } from './design';
const { friendlyTimeInputs, resolveLocalTime, timeZoneLabel, TIME_ZONES } = require('./timeInputs');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function LocalTimeFields({ date, setDate, zone, setZone, offset, setOffset, required = false }) {
  const s = useStyles(), { colors } = useDesign(), fields = friendlyTimeInputs(date);
  const [customZone, setCustomZone] = useState(!TIME_ZONES.some(([value]) => value === zone));
  const change = (key, value) => { setDate({ ...fields, [key]: value }); setOffset(''); };
  let resolution = null;
  try { resolution = resolveLocalTime(fields, zone); } catch { /* The review action gives incomplete fields their recovery message. */ }
  function numberField(key, label, placeholder, maximum = 2) {
    return <View style={[s.form, { flexGrow: 1, flexBasis: key === 'year' ? 100 : 76, minWidth: 76 }]}><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} value={fields[key]} onChangeText={(value) => change(key, value)} maxLength={maximum} inputMode="numeric" keyboardType="number-pad" autoComplete="off" autoCorrect={false} placeholder={placeholder} placeholderTextColor={colors.muted} style={s.input} /></View>;
  }
  return <>
    <Text style={s.h3}>Date</Text>
    <View style={s.filterRow}>{numberField('day', 'Day', '15')}<View style={[s.form, { flexGrow: 2, flexBasis: 140 }]}><Text style={s.label}>Month</Text><View style={s.pickerBox}><Picker accessibilityLabel="Month" selectedValue={fields.month ? String(Number(fields.month)) : ''} onValueChange={(value) => change('month', value)} style={s.picker}><Picker.Item label="Choose month" value="" />{MONTHS.map((month, index) => <Picker.Item key={month} label={month} value={String(index + 1)} />)}</Picker></View></View>{numberField('year', 'Year', '2027', 4)}</View>
    <Text style={s.h3}>Local time</Text><Paragraph small muted>Use a 24-hour time. For example, 14:30 means 2:30 in the afternoon.</Paragraph>
    <View style={s.filterRow}>{numberField('hour', 'Hour', '10')}{numberField('minute', 'Minute', '30')}</View>
    <Text style={s.label}>Time-zone location</Text><View style={s.pickerBox}><Picker accessibilityLabel="Time-zone location" selectedValue={customZone ? 'other' : zone} onValueChange={(value) => { setOffset(''); if (value === 'other') setCustomZone(true); else { setCustomZone(false); setZone(value); } }} style={s.picker}>{TIME_ZONES.map(([value, label]) => <Picker.Item key={value} label={label} value={value} />)}<Picker.Item label="Another time-zone location" value="other" /></Picker></View>
    {customZone ? <View style={s.form}><Text style={s.label}>Another location</Text><TextInput accessibilityLabel="Another time-zone location" value={zone} onChangeText={(value) => { setZone(value); setOffset(''); }} maxLength={80} autoComplete="off" autoCorrect={false} autoCapitalize="none" placeholder="For example, Europe/Berlin" placeholderTextColor={colors.muted} style={s.input} /><Paragraph small muted>Use the city-based time-zone name from your device settings.</Paragraph></View> : null}
    <Paragraph muted small>The location determines the clock offset for your chosen date. Check the exact time in the review before saving.</Paragraph>
    {resolution?.kind === 'unique' ? <Paragraph small>Time in {timeZoneLabel(zone)}: UTC{resolution.candidates[0].offset} on this date.</Paragraph> : null}
    {resolution?.kind === 'gap' ? <Paragraph small>There is a clock change at this local time in {timeZoneLabel(zone)}. Choose another time.</Paragraph> : null}
    {resolution?.kind === 'ambiguous' ? <View style={s.context}><Paragraph>This time happens twice when the clocks change in {timeZoneLabel(zone)}. Choose which one you mean.</Paragraph>{resolution.candidates.map((candidate, index) => <TouchableOpacity key={candidate.when} accessibilityRole="radio" accessibilityLabel={`${index === 0 ? 'First' : 'Second'} occurrence, UTC${candidate.offset}`} accessibilityState={{ checked: offset === candidate.offset }} aria-checked={offset === candidate.offset} onPress={() => setOffset(candidate.offset)} style={s.checkRow}><Text aria-hidden={true} accessible={false} style={[s.checkbox, offset === candidate.offset && s.checked]}>{offset === candidate.offset ? '\u2713' : ''}</Text><View style={s.grow}><Paragraph>{index === 0 ? 'First occurrence' : 'Second occurrence'} (UTC{candidate.offset})</Paragraph></View></TouchableOpacity>)}</View> : null}
    {!required ? <TextLink title="Leave the date and time undecided" onPress={() => { setDate({ day: '', month: '', year: '', hour: '', minute: '' }); setOffset(''); }} /> : null}
  </>;
}
