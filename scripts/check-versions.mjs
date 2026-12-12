// Fails when the version is not the same everywhere it is written. With an argument (a tag such as `v0.2.0`, or a
// version), every place must also be that version, and settings that must not ship in a release are checked too
// (`release-gates.mjs`).
//
//   node scripts/check-versions.mjs [v0.2.0]
import { HELPER_CHANNEL_FILE, releaseGateProblems } from './release-gates.mjs';
import { VERSION, places, readText } from './versions.mjs';

const wanted = process.argv[2]?.replace(/^v/, '');
if (wanted !== undefined && !VERSION.test(wanted)) {
  console.error(`"${process.argv[2]}" is not a version like v1.2.3 or v1.2.3-rc.1.`);
  process.exit(1);
}

const found = places.map((place) => ({ place, value: place.read(readText(place.file)) }));
const base = wanted ?? found[0]?.value;
let bad = 0;
if (typeof base !== 'string' || !VERSION.test(base)) {
  console.error(`${found[0]?.place.file}: "${base}" is not a version like 1.2.3 or 1.2.3-rc.1.`);
  bad += 1;
} else {
  for (const { place, value } of found) {
    const expected = place.expected(base);
    const ok = value === expected;
    if (!ok) bad += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${place.file}: ${value === undefined ? '(no version found)' : value}${ok ? '' : `, expected ${expected}`}`);
  }
}
if (bad > 0) {
  console.error(`\n${bad} place(s) do not match${wanted === undefined ? ' each other' : ` ${wanted}`}. \`node scripts/set-version.mjs <version>\` writes them all.`);
  process.exit(1);
}
const gates = releaseGateProblems({ tag: process.argv[2], helperChannelSource: readText(HELPER_CHANNEL_FILE) });
if (gates.length > 0) {
  for (const problem of gates) console.error(`FAIL ${problem}`);
  process.exit(1);
}
console.log(`\nAll ${found.length} places are at ${base}${wanted === undefined ? '' : ', and nothing that must not ship is set'}.`);
