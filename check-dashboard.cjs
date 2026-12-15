const assert = require('node:assert/strict');
const document = { getElementById: () => null, querySelectorAll: () => [] };
const window = { addEventListener() {} };
eval(require('node:fs').readFileSync('app.js','utf8') + `
assert.deepEqual(COMPASS_TICK_TEXT, 'N NE E SE S SW W NW N'.split(' '));
'N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split(' ').forEach((label,i) =>
  assert.equal(windDirectionLabel(i*22.5),label));
assert.equal(windDirectionLabel(-45),'NW');
assert.equal(windDirectionLabel(360),'N');
assert(utcOffsetOptions().includes('America/Denver'));
const rows = [315,315,45,45].map((WindDirection,i)=>({
  event_timestamp_utc:'2026-12-14T07:00:00Z', derived:{WindDirection,WindSpeed:[2,4,5,null][i]}
}));
assert.deepEqual(tracePoints(rows,'WindDirection').map(p=>p.y),[315,315,45]);
for (const [day,hour,length] of [['2026-03-08',7,23],['2026-11-01',6,25],['2026-12-14',7,24],['2026-07-01',6,24]]) {
  const start=localDateInputToUtcStart(day),end=localDateInputToUtcEnd(day);
  assert.equal(new Date(start).getUTCHours(),hour);
  assert.equal((Date.parse(end)-Date.parse(start)+1000)/3600000,length);
  assert.equal(formatDateInputValueFromUtc(end),day);
}
state.controls.utcOffset='+05:30';
assert.equal(localDateInputToUtcStart('2026-12-14'),'2026-12-13T18:30:00Z');
assert.equal(localCalendarDayCount('2026-01-01','2026-01-30'),30);
assert.equal(localCalendarDayCount('2026-01-01','2026-01-31'),31);
assert.equal(addCalendarDaysIso('2026-01-01',29),'2026-01-30');
state.controls.utcOffset='America/Denver';
state.controls.rangePreset='custom';
state.controls.customStartUtc=localDateInputToUtcStart('2026-01-01');
state.controls.customEndUtc=localDateInputToUtcEnd('2026-01-30');
assert.equal(customRangeValidationMessage(),'');
assert.deepEqual(customRangeInputBounds('2026-01-01',"2026-01-30"),{
  startMin:'2026-01-01',startMax:'2026-01-30',endMin:'2026-01-01',endMax:'2026-01-30'
});
assert.equal(customRangeInputBounds('2026-01-01','').endMax,'2026-01-30');
assert.equal(customRangeInputBounds('','2026-01-31').startMin,'2026-01-02');
state.controls.customEndUtc=localDateInputToUtcEnd('2026-01-31');
assert(customRangeValidationMessage().includes('30 local calendar days'));
state.controls.customStartUtc=localDateInputToUtcStart('2026-03-07');
state.controls.customEndUtc=localDateInputToUtcEnd('2026-04-05');
assert.equal(localCalendarDayCount('2026-03-07','2026-04-05'),30);
assert.equal(new Date(state.controls.customStartUtc).getUTCHours(),7);
assert.equal(new Date(state.controls.customEndUtc).getUTCHours(),5);
assert.equal(customRangeValidationMessage(),'');
state.controls.customStartUtc=localDateInputToUtcStart('2026-10-25');
state.controls.customEndUtc=localDateInputToUtcEnd('2026-11-23');
assert.equal(localCalendarDayCount('2026-10-25','2026-11-23'),30);
assert.equal(new Date(state.controls.customStartUtc).getUTCHours(),6);
assert.equal(new Date(state.controls.customEndUtc).getUTCHours(),6);
assert.equal(customRangeValidationMessage(),'');
state.controls.customStartUtc=localDateInputToUtcStart('2024-01-01');
state.controls.customEndUtc=localDateInputToUtcEnd('2024-12-31');
assert.equal(localCalendarDayCount('2024-01-01','2024-12-31'),366);
assert.equal(addCalendarDaysIso('2024-01-01',365),'2024-12-31');
assert(customRangeValidationMessage().includes('30 local calendar days'));
assert.equal(RANGE_MINIMUM_RESOLUTION['90d'],'3h');
assert.equal(RANGE_MINIMUM_RESOLUTION.all,undefined);
assert.equal(normalizeRangePresetValue('all'),'90d');
assert.equal(normalizeRangePresetValue('90d'),'90d');
assert.equal(normalizeRangePresetValue('30d'),'30d');
const ninetyDayBounds=resolvedFetchBounds('90d');
assert.equal(ninetyDayBounds.end.getTime()-ninetyDayBounds.start.getTime(),90*24*60*60*1000);
state.controls.rangePreset='90d';
assert.equal(minimumResolutionForSelection(),'3h');
state.controls.rangePreset='custom';
state.controls.customStartUtc=localDateInputToUtcStart('2026-01-01');
state.controls.customEndUtc=localDateInputToUtcEnd('2026-01-30');
const indexHtml=require('node:fs').readFileSync('index.html','utf8');
assert(indexHtml.includes('<option value="90d">90 Days</option>'));
assert(!indexHtml.includes('Year to Date'));
assert(!indexHtml.includes('value="all"'));
assert.equal(normalizePollIntervalValue('off'),'off');
assert.equal(normalizePollIntervalValue('1m'),'1m');
assert.equal(normalizePollIntervalValue('5m'),'5m');
assert.equal(normalizePollIntervalValue('15m'),'15m');
assert.equal(normalizePollIntervalValue('bogus'),'5m');
assert.equal(POLL_INTERVAL_OPTIONS.off.ms,0);
assert.equal(POLL_INTERVAL_OPTIONS['5m'].ms,300000);
assert.equal(FILTER_CHANGE_DEBOUNCE_MS,250);
state.controls.rangePreset='30d';
assert.equal(automaticRefreshSuspensionReason(),'30 Days');
state.controls.rangePreset='7d';
assert.equal(automaticRefreshSuspensionReason(),'');
assert.equal(parseRetryAfterSeconds(null),60);
assert.equal(parseRetryAfterSeconds('45'),45);
assert.equal(parseRetryAfterSeconds('9999'),300);
assert(indexHtml.includes('id="poll-interval-input"'));
assert(indexHtml.includes('<option value="off">Off</option>'));
assert(indexHtml.includes('<option value="1m">1 Minute</option>'));
assert(indexHtml.includes('<option value="5m" selected>5 Minutes</option>'));
assert(indexHtml.includes('<option value="15m">15 Minutes</option>'));
assert(indexHtml.includes('id="manual-refresh-button"'));
assert(indexHtml.includes('id="next-refresh"'));
assert(!indexHtml.includes('poll_interval_seconds'));
assert.equal(normalizeWindDirection(-45),315);
assert.equal(windDirectionSectorIndex(348.75),0);
assert.equal(windDirectionSectorIndex(11.25),1);
assert.equal(windDirectionLabel(315),'NW');
assert.equal(windDirectionLabel(45),'NE');
const windRoseFixture=buildWindRose([
  {event_timestamp_utc:'2026-12-14T11:00:00Z',derived:{WindDirection:315,WindSpeed:2}},
  {event_timestamp_utc:'2026-12-14T11:01:00Z',derived:{WindDirection:315,WindSpeed:4}},
  {event_timestamp_utc:'2026-12-14T11:02:00Z',derived:{WindDirection:45,WindSpeed:5}},
]);
assert.equal(windRoseFixture.totalValidObservations,3);
assert(Math.abs(windRoseFixture.percentages[14].reduce((a,b)=>a+b,0)-200/3)<1e-9);
assert(Math.abs(windRoseFixture.percentages[2].reduce((a,b)=>a+b,0)-100/3)<1e-9);
const windRoseTestLayout=windRoseLayout();
assert.equal(windRoseTestLayout.polar.angularaxis.direction,'clockwise');
assert.equal(windRoseTestLayout.polar.angularaxis.rotation,90);
assert.equal(windRoseTestLayout.polar.barmode,'stack');
assert(indexHtml.includes('id="weather-wind-rose-chart"'));
assert(indexHtml.includes('id="weather-wind-rose-meta"'));
assert(!indexHtml.includes('weather-wind-rose-image'));

`);
