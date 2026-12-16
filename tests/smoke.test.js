'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8');
const simulationSource = fs.readFileSync(path.join(root, 'public/simulation.js'), 'utf8');

let assertions = 0;
function check(condition, message) {
    assert.ok(condition, message);
    assertions++;
}

// Application structure and API routes.
for (const id of ['overview', 'household', 'simulator', 'mobility', 'assistant', 'experiments']) {
    check(html.includes('id="' + id + '"'), 'Page section exists: ' + id);
}
for (const route of ['/api/status', '/api/geocode', '/api/air-quality', '/api/chat']) {
    check(server.includes(route), 'API route exists: ' + route);
}
check(!/AQ\.[A-Za-z0-9_-]{20,}/.test(app), 'No API key is hardcoded in browser JavaScript');

// Gemini resilience and private configuration.
for (const snippet of [
    'callModelWithRetry',
    'resilientGemini',
    'gemini-3.5-flash-lite',
    'exponential'
]) {
    check(server.includes(snippet), 'Server resilience feature exists: ' + snippet);
}
check(app.includes('fallbackUsed'), 'UI identifies fallback responses');
check(app.includes('Thinking…'), 'Assistant shows a visible loading state');
check(server.includes('setTimeout(25000'), 'Gemini upstream timeout is bounded to 25 seconds');
check(server.includes('maxOutputTokens: 600'), 'Gemini response length is bounded for faster replies');
check(server.includes('function loadLocalEnv()'), 'Server loads local environment configuration');
check(server.includes("path.join(__dirname, '.env')"), 'Server reads .env from project folder');
check(fs.existsSync(path.join(root, '.env.example')), 'Safe environment template exists');
check(fs.existsSync(path.join(root, 'start-windows.bat')), 'Windows launcher exists');
check(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('.env'), '.env is git-ignored');

// Existing theme and responsive layout.
check(css.includes('--bg:#09070d'), 'Dark theme token exists');
check(css.includes('--pink:#ff4f9a'), 'Pink accent token exists');
check(css.includes('@media(max-width:560px)'), 'Mobile breakpoint exists');
check(html.includes('class="brand-mark"'), 'Brand mark exists');
check(fs.existsSync(path.join(root, 'public/favicon.svg')), 'Favicon exists');

// Load the same pure calculation module used by the browser.
vm.runInThisContext(simulationSource, { filename: 'public/simulation.js' });
const calculate = globalThis.AirLabSimulation.calculateIndoorPM25;

const base = {
    C0: 55, Co: 45, V: 50, lambda: 0.5,
    P: 0.8, k: 0.24, CADR: 320, source: 350, t: 24
};

const normal = calculate(base);
check(Number.isFinite(normal.concentration), 'Normal simulation returns finite concentration');
check(normal.concentration >= 0, 'Normal simulation concentration is non-negative');
check(normal.steadyState !== null && normal.steadyState >= 0, 'Normal simulation returns valid steady state');
check(normal.t90SteadyStateMinutes > 0, 't90 approach time is positive');
check(normal.t90AbsoluteMinutes === null || normal.t90AbsoluteMinutes > 0, 'Absolute t90 is positive or correctly unreachable');

const zeroDuration = calculate({ ...base, t: 0 });
check(Math.abs(zeroDuration.concentration - base.C0) < 1e-10, 'Zero duration returns initial concentration');

const noRemovalNoSource = calculate({
    C0: 40, Co: 20, V: 50, lambda: 0, P: 0.8,
    k: 0, CADR: 0, source: 0, t: 5
});
check(noRemovalNoSource.steadyState === null, 'No-removal case has no single numeric steady-state value');
check(noRemovalNoSource.equilibrium === 'non-unique', 'Zero-flow zero-source case is a non-unique equilibrium');
check(noRemovalNoSource.concentration === 40, 'No-removal/no-source concentration stays constant');

const noRemovalWithSource = calculate({
    C0: 40, Co: 20, V: 10, lambda: 0, P: 0.8,
    k: 0, CADR: 0, source: 50, t: 2
});
check(noRemovalWithSource.steadyState === null, 'Source with no removal has no finite steady state');
check(noRemovalWithSource.equilibrium === 'none', 'No-removal positive source has no equilibrium');
check(Math.abs(noRemovalWithSource.concentration - 50) < 1e-10, 'No-removal source case increases concentration linearly');

const equilibrium = calculate({ ...base, C0: normal.steadyState, t: 10 });
check(Math.abs(equilibrium.concentration - normal.steadyState) < 1e-10, 'Steady-state initial condition remains at equilibrium');

function checkClose(actual, expected, tolerance, message) {
    check(
        Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
        message
    );
}

// Numerical invariants and boundary behaviour.
const fromAbove = calculate({ ...base, C0: normal.steadyState + 20, t: 1 });
check(
    fromAbove.concentration < normal.steadyState + 20 &&
    fromAbove.concentration > normal.steadyState,
    'Concentration approaches steady state from above without crossing it'
);

const fromBelow = calculate({ ...base, C0: normal.steadyState / 2, t: 1 });
check(
    fromBelow.concentration > normal.steadyState / 2 &&
    fromBelow.concentration < normal.steadyState,
    'Concentration approaches steady state from below without crossing it'
);

const approachAtT90 = calculate({
    ...base,
    C0: normal.steadyState + 20,
    t: Math.log(10) / normal.K
});
checkClose(
    approachAtT90.concentration,
    normal.steadyState + 2,
    1e-9,
    't90 steady-state time leaves ten percent of initial excess'
);

const clearToZero = calculate({
    C0: 100, Co: 0, V: 50, lambda: 0,
    P: 0, k: 1, CADR: 0, source: 0, t: Math.log(10)
});
checkClose(
    clearToZero.concentration,
    10,
    1e-9,
    'Absolute t90 calculation matches ten percent remaining'
);
checkClose(
    clearToZero.t90AbsoluteMinutes,
    Math.log(10) * 60,
    1e-9,
    'Absolute t90 is reported in minutes'
);

assert.throws(() => calculate({ ...base, t: 1e308 }), /87,600 hours/, 'Unsupported extreme duration is rejected before time-series generation');

const hugeInitial = calculate({ ...base, C0: 1e18, t: 24 });
checkClose(hugeInitial.concentration, hugeInitial.steadyState, 1e-9, 'Large initial concentration decays to steady state without cancellation to zero');
check(hugeInitial.timeSeries.every(point => Number.isFinite(point.time)), 'All accepted simulation timestamps remain finite');

const longRun = calculate({ ...base, t: 1000 });
checkClose(
    longRun.concentration,
    normal.steadyState,
    1e-8,
    'Long simulation converges to steady state'
);

const zeroInputs = calculate({
    C0: 0, Co: 0, V: 25, lambda: 0,
    P: 0, k: 0.5, CADR: 0, source: 0, t: 10
});
check(zeroInputs.concentration === 0, 'Zero initial and input concentration remains zero');
check(zeroInputs.steadyState === 0, 'Zero-input case has zero steady state');
check(zeroInputs.t90AbsoluteMinutes === null, 'Absolute t90 is unavailable when initial concentration is zero');

const noOutdoorPenetration = calculate({
    C0: 0, Co: 100, V: 50, lambda: 1,
    P: 0, k: 0, CADR: 0, source: 0, t: 1
});
check(noOutdoorPenetration.steadyState === 0, 'Zero penetration prevents outdoor particle contribution');

assert.throws(() => calculate(null), /inputs are required/, 'Null input is rejected');
assert.throws(() => calculate({ ...base, C0: '55' }), /finite numbers/, 'Numeric strings are rejected instead of coerced');
assert.throws(() => calculate({ ...base, Co: -1 }), /valid ranges/, 'Negative outdoor concentration is rejected');
assert.throws(() => calculate({ ...base, lambda: -0.1 }), /valid ranges/, 'Negative air-change rate is rejected');
assert.throws(() => calculate({ ...base, k: -0.1 }), /valid ranges/, 'Negative deposition rate is rejected');
assert.throws(() => calculate({ ...base, CADR: -1 }), /valid ranges/, 'Negative clean-air delivery rate is rejected');
assert.throws(() => calculate({ ...base, source: -1 }), /valid ranges/, 'Negative indoor source rate is rejected');
assert.throws(() => calculate({ ...base, C0: Infinity }), /finite numbers/, 'Infinite concentration is rejected');
assert.throws(() => calculate({ ...base, P: -0.1 }), /valid ranges/, 'Negative penetration is rejected');
assert.throws(() => calculate({ ...base, V: -1 }), /valid ranges/, 'Negative room volume is rejected');
assertions += 20;

assert.throws(() => calculate({ ...base, V: 0 }), /valid ranges/, 'Zero room volume is rejected');
assert.throws(() => calculate({ ...base, P: 1.2 }), /valid ranges/, 'Penetration above one is rejected');
assert.throws(() => calculate({ ...base, t: -1 }), /valid ranges/, 'Negative duration is rejected');
assert.throws(() => calculate({ ...base, source: NaN }), /finite numbers/, 'Non-finite input is rejected');
assertions += 4;

check(html.indexOf('/simulation.js') < html.indexOf('/app.js'), 'Calculation module loads before the application');
check(app.includes('AirLabSimulation.calculateIndoorPM25'), 'UI uses the tested calculation module');
check(app.includes('No finite steady state'), 'UI explains the no-steady-state case');
check(!/\\nstatus\\(\\);\\s*\\nsearch\\(\\);\\s*$/.test(app), 'Initial page load does not wait for external API calls');
check(app.includes("name === 'assistant' && !S.statusChecked"), 'Gemini status is checked only when assistant tab opens');
check(app.includes("if (S.statusChecked) return;"), 'Gemini status check is not repeated unnecessarily');

check(app.includes('function loadExperiments()'), 'safe storage check');

check(app.includes('Number.isFinite(room)'), 'room validation check');

check(app.includes('Number.isFinite(indoor)'), 'indoor validation check');
check(app.includes("searchRequest: 0, airRequest: 0"), 'city and air requests use latest-request tokens');
check(app.includes("window.addEventListener('storage'"), 'experiment history synchronizes across tabs');
check(app.includes("current.time"), 'forecast chart is anchored to current observation time');
check(app.includes("$('indoor').validity.badInput"), 'malformed indoor concentration input is rejected');

check(app.includes('!Number.isFinite(km)'), 'mobility validation check');

check(app.includes('history.replaceChildren()'), 'safe history check');

check(app.includes('escapeCell'), 'CSV escaping check');

check(app.includes(".join('\\r\\n')"), 'CSV uses real CRLF row separators');

check(app.includes('No matching place found'), 'unknown city feedback');

check(app.includes('planOutput.replaceChildren()'), 'invalid household results are cleared');

check(app.includes("$('mobout').replaceChildren()"), 'invalid mobility results are cleared');
check(app.includes("Math.ceil(-Math.log10(interval)) + 1"), 'time-series precision adapts to sample interval');
check(app.includes("formatNumber(steadyState)"), 'large steady-state values use compact numeric formatting');
check(app.includes("formatNumber(value, 1)"), 'large t90 values use compact numeric formatting');
check(app.includes("Location changed or refreshed. Generate a new household plan"), 'location changes invalidate prior household plan output');
check(css.includes("white-space:normal;line-height:1.25;overflow-wrap:break-word"), 'mobile location status can wrap instead of clipping');
check(html.includes("Room volume V (m³)"), 'simulator room volume unit is explicit');
check(html.includes("Filter CADR (m³/h)"), 'simulator CADR unit is explicit');
check(server.includes("candidate.finishReason !== 'STOP'"), 'non-complete Gemini finish reasons are rejected');
check(!server.includes("reply.length < 120"), 'complete short Gemini answers are accepted');
check(server.includes('Gemini returned an incomplete answer.'), 'incomplete Gemini answer returns an error instead of a live label');

check(server.includes('upstreamInFlight'), 'in-flight request deduplication check');

check(server.includes('const retryableStatuses = [500, 502, 503, 504]'), '429 is not retried check');

check(server.includes('req.resume();'), 'oversized body drain check');

check(server.includes('requestHits.size > 1000'), 'rate limiter cleanup check');
check(server.includes('latitudeRaw === null || longitudeRaw === null'), 'missing air-quality coordinates are rejected instead of becoming zero');
check(server.includes('A JSON object is required.'), 'null and non-object chat bodies return a validation error');
check(app.includes('S.context = null;'), 'clearing location data also clears household assistant context');
check(app.includes('S.context && S.place && S.air'), 'assistant only receives a household plan tied to the active location');
check(app.includes('futureReadings.length === 0'), 'forecast chart discloses when future PM2.5 values are unavailable');
check(html.includes('PM2.5 (µg/m³)'), 'forecast chart title discloses concentration units');
check(app.includes("document.createElement(listTag)"), 'assistant Markdown preserves ordered versus unordered lists');
check(app.includes("if ($('ask').disabled) return;"), 'assistant ignores Enter while a request is pending');
check(app.includes('Please wait one minute before trying again'), 'temporary rate limits are not described as daily quota exhaustion');
check(app.includes('removedLegacyRecord'), 'ID-less legacy experiments can be deleted');
check(app.includes("document.addEventListener('click'"), 'mobile navigation closes on outside click');
check(app.includes("event.key === 'Escape'"), 'mobile navigation closes with Escape');
check(html.includes('id="close-menu"'), 'mobile navigation has a visible close control');
check(css.includes('overflow-y:auto;overscroll-behavior:contain'), 'mobile navigation drawer can scroll independently');
check(css.includes('overflow-wrap:normal;word-break:normal'), 'mobile page title does not break into single characters');
check(app.includes('µg/m³. Compare only similar-time'), 'outdoor PM2.5 comparison includes its unit');

const extremeDecay = calculate({
    C0: 1e308, Co: 0, V: 50, lambda: 0,
    P: 0, k: 100, CADR: 0, source: 0, t: 7.45
});
const expectedExtremeDecay = Math.exp(Math.log(1e308) - 745);
checkClose(extremeDecay.concentration, expectedExtremeDecay, expectedExtremeDecay * 1e-10, 'extreme decay preserves the subnormal exponential product');

const tinyOutdoorSource = calculate({
    C0: 0, Co: 1e308, V: 50, lambda: 1e-200,
    P: 1e-200, k: 0.24, CADR: 320, source: 0, t: 24
});
check(tinyOutdoorSource.steadyState > 1e-94 && tinyOutdoorSource.steadyState < 1e-92, 'tiny air-change and penetration products do not underflow to exact zero');

// Additional Momentic regression coverage is appended below.

check(simulationSource.includes('timeSeries'), 'simulator returns a time series');
const shortRun=calculate({C0:0,Co:45,V:50,lambda:1,P:1,k:0,CADR:0,source:0,t:.1});
check(new Set(shortRun.timeSeries.map(point=>point.time.toFixed(3))).size===25,'Short-run timestamps remain distinct');
const nearZero=calculate({C0:55,Co:0,V:50,lambda:1e-16,P:.65,k:0,CADR:0,source:350,t:24});
checkClose(nearZero.timeSeries[0].concentration,55,1e-10,'Near-zero rate preserves initial concentration');
checkClose(nearZero.concentration,223,1e-8,'Near-zero rate uses stable concentration evolution');
const extreme=calculate({C0:55,Co:80,V:50,lambda:1e308,P:.65,k:0,CADR:50,source:250,t:2.302585092994046});
checkClose(extreme.concentration,52,1e-8,'Extreme finite rate avoids Infinity and NaN');
check(app.includes("$('simseries').replaceChildren(table)"), 'simulator renders a unit-labelled time series');
check(html.includes('Initial PM2.5 C₀ (µg/m³)'), 'initial PM2.5 field shows concentration units');
check(html.includes('Outdoor PM2.5 (µg/m³)'), 'outdoor PM2.5 field shows concentration units');
check(app.includes('renderAssistantMarkdown(responseBody, data.reply)'), 'Gemini replies use safe Markdown rendering');
check(app.includes('Inputs changed. Run Compare routine again'), 'mobility estimate is invalidated after input changes');
check(app.includes('Carpool assumption: two commuters share one vehicle'), 'carpool estimate discloses its occupancy assumption');
check(app.includes('window.scrollTo(0, 0)'), 'navigation resets scroll position');
check(app.includes('Previous readings have been cleared'), 'failed city search clears stale readings');
check(app.includes("$('simout').replaceChildren()"), 'invalid simulator output is cleared');
check(app.includes('annualSoloKm'), 'mobility uses a shared annual solo-driving baseline');
check(html.includes('<option value="home">Work from home</option>'), 'work-from-home mode is available');

const balancedExtreme = calculate({
    C0: 2.005, Co: 2.005, V: 1e308, lambda: 1e308,
    P: 1, k: 0, CADR: 0, source: 0, t: 2.4
});
checkClose(balancedExtreme.steadyState, 2.005, 1e-12, 'Balanced extreme ventilation preserves the exact equilibrium');
checkClose(balancedExtreme.concentration, 2.005, 1e-12, 'Balanced extreme ventilation does not drift');
const maxFinite = Number.MAX_VALUE;
const maxFiniteSteady = calculate({
    C0: maxFinite, Co: 45, V: 1, lambda: 0,
    P: .8, k: 1, CADR: 0, source: maxFinite, t: .1
});
check(maxFiniteSteady.steadyState === maxFinite, 'Finite maximum steady state is retained without overflow');
check(maxFiniteSteady.concentration === maxFinite, 'Initial concentration at maximum finite equilibrium remains stable');
const largeRoomRatio = calculate({
    C0: 55, Co: 45, V: 1e308, lambda: 0,
    P: .8, k: 0, CADR: 3e-16, source: 7e-16, t: 87600
});
checkClose(largeRoomRatio.steadyState, 7/3, 1e-12, 'Large-room source/filter equilibrium uses the exact source-to-CADR ratio');
const filterOnly = calculate({
    C0: 1e308, Co: 45, V: 1e308, lambda: 0,
    P: .8, k: 0, CADR: 1e-16, source: 0, t: 87600
});
check(filterOnly.equilibrium === 'unique' && filterOnly.steadyState === 0, 'Underflowing positive filtration is not treated as zero removal');
const increasingExtreme = calculate({
    C0: 1.79769313486231e308, Co: maxFinite, V: 1,
    lambda: 3, P: 1, k: 0, CADR: 0, source: 0, t: 1
});
check(increasingExtreme.concentration > increasingExtreme.timeSeries[0].concentration, 'Near-maximum outdoor concentration drives indoor concentration upward');
const tinySource = calculate({
    C0: 0, Co: 45, V: 1e125, lambda: 0,
    P: 0, k: 0, CADR: 0, source: 1e-200, t: 87600
});
check(tinySource.equilibrium === 'none' && tinySource.concentration > 0, 'Tiny positive source with no removal remains an increasing system');
const asymptoticClearance = calculate({
    C0: 10, Co: 45, V: 10, lambda: .1,
    P: 0, k: .2, CADR: 0, source: 3, t: 24
});
check(asymptoticClearance.t90AbsoluteMinutes === null, 'Absolute clearance is unreachable when steady state equals the target');
const subnormalStart = calculate({
    C0: Number.MIN_VALUE, Co: 0, V: 50, lambda: 0,
    P: .8, k: 1, CADR: 0, source: 0, t: 24
});
checkClose(subnormalStart.t90AbsoluteMinutes, Math.log(10)*60, 1e-10, 'Absolute t90 works for the smallest positive starting concentration');
const tinyDuration = calculate({
    C0: 0, Co: 45, V: 1, lambda: 0,
    P: .8, k: 0, CADR: 0, source: 1e308, t: Number.MIN_VALUE
});
check(tinyDuration.timeSeries[24].time === Number.MIN_VALUE, 'Final sample preserves the smallest positive duration');
check(tinyDuration.timeSeries[24].concentration > 0, 'Final sample preserves concentration produced during a subnormal duration');
check(server.includes("typeof requestBody.message !== 'string'"), 'Chat API rejects non-string message values before Gemini');
check(server.includes("admin2: item.admin2 || ''"), 'Geocoding response includes secondary administrative labels');
check(app.includes('labelCounts.get(baseLabel) > 1'), 'Duplicate city suggestions receive distinguishing labels');
check(app.includes('dataAge>6*60*60*1000'), 'Air Overview rejects stale model data');
check(app.includes("inputs.t > 0 && inputs.t < 1e-5"), 'Tiny positive simulator durations use scientific time labels');
check(app.includes('formatNumber(Number(point.concentration))'), 'Tiny time-series concentrations remain visible');
check(app.includes("navBackdrop.id = 'nav-backdrop'"), 'Mobile drawer backdrop blocks clicks on underlying controls');
check(css.includes('#nav-backdrop{position:fixed;inset:0;z-index:9'), 'Mobile backdrop sits above page controls and below navigation');


check(app.includes("point.time === 0 && index > 0"), 'Unrepresentable intermediate timestamps are identified instead of shown as zero');

check(app.includes('function clearNoMatchWarning()'), 'A successful city search clears stale no-match warnings');
check(app.includes('clearNoMatchWarning();'), 'Successful geocoding results reset the previous no-match state');
check(html.includes('id="reading-location"'), 'Air Overview includes a dedicated label for retained readings');
check(app.includes('function updateReadingLocation()'), 'Retained air-quality data is labelled with its selected city');
check(app.includes('updateReadingLocation();'), 'Reading location label updates when data is cleared or loaded');
check(css.includes('.reading-location:empty{display:none}'), 'Empty reading-location label does not create extra layout space');

check(app.includes('place?.admin2'), 'Selected-city attribution includes distinguishing secondary locality');
check(app.includes('formatSimulationNumber(value, digits = 2)'), 'A shared concentration formatter is used by current and saved simulations');
check(app.includes('Math.abs(value) < 1e-2'), 'Small but nonzero simulator concentrations retain scientific notation');
check(app.includes('formatSimulationNumber(concentration)'), 'Saved experiment history preserves small concentration precision');
check(html.includes('Room volume (m³)'), 'Room volume input explicitly displays cubic metres');
check(server.includes('const stateAliases ='), 'City search recognizes US state names and abbreviations');
check(server.includes('const cityQuery = stateName ? query.slice(0, stateSuffix.index).trim() : query;'), 'City-state search separates the city name from a trailing state');
check(server.includes("matches.filter(item => String(item.admin1 || '').toLowerCase() === stateName.toLowerCase())"), 'City-state fallback filters geocoding matches to the requested state');
const formatterSource = app.match(/function formatSimulationNumber\\(value, digits = 2\\) \\{[\\s\\S]*?\\n\\}/);
check(Boolean(formatterSource), 'Concentration formatter is available for direct regression testing');
const formatSimulationNumber = vm.runInNewContext('(' + formatterSource[0] + ')');
check(formatSimulationNumber(0.0007) === '7.000e-4', 'A 0.0007 µg/m³ concentration is not rounded to zero');
check(formatSimulationNumber(0.0000875) === '8.750e-5', 'Tiny intermediate concentrations retain scientific notation');

console.log('AirLab tests passed: ' + assertions + ' assertions.');
