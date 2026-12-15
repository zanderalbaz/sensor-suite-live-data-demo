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
`);
