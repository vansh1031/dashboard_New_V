// Runs the end-to-end suites against the running launcher.
//   node tools/e2e/run.js                 all suites
//   node tools/e2e/run.js hazard drone    only some
// Report: tools/e2e/out/report.md · screenshots: tools/e2e/out/*.png
const { writeReport } = require('./lib');
const ALL = ['platform', 'digital_twin', 'edge_ai', 'hazard', 'predictive', 'drone', 'oee'];
(async () => {
  const pick = process.argv.slice(2);
  for (const name of ALL.filter((n) => !pick.length || pick.includes(n))) {
    console.log(`\n── ${name} ──`);
    try { await require('./' + name)(); } catch (e) { console.log('suite crashed: ' + e.message); }
  }
  const { pass, total } = writeReport();
  console.log(`\n${pass} / ${total} passed · report: tools/e2e/out/report.md`);
  process.exit(pass === total ? 0 : 1);
})();
