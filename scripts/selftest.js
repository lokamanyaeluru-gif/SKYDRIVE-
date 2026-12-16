'use strict';
// Terminal selftest: same subsystem report as the pill `selftest`
// command. No network, no screen capture, no secrets printed.
// Exit 0 unless a subsystem FAILs (warn = optional tool/key missing).
const path = require('path');
const { loadEnv } = require('../src/agent/config');
const { runSelfTest } = require('../src/agent/selftest');
(async()=>{
  const root = path.join(__dirname, '..');
  loadEnv(root);
  const r = await runSelfTest({root, env:process.env});
  console.log(r.message);
  process.exit(r.overall === 'fail' ? 1 : 0);
})().catch(e=>{ console.error(e); process.exit(1); });
