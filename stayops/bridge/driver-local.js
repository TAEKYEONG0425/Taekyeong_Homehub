// StayOps — 로컬 실행기 드라이버(worker.js --driver 용).
//
//   node bridge/worker.js --allow-live --driver bridge/driver-local.js --interval 20
//
// worker.js 가 큐에서 가져온 작업을 이 드라이버로 넘기면, 이 파일이
// lib/channels/executor 를 불러 headless Chrome 으로 파트너센터를 실제로 다룬다.
'use strict';
const executor = require('../lib/channels/executor');

module.exports = {
  name: 'stayops-executor',
  async execute(job, { sessions } = {}) {
    const result = await executor.runJob(job, { allowWrite: true });
    return {
      ok: Boolean(result && result.ok),
      applied: Boolean(result && result.applied),
      evidence: (result && result.evidence) || null,
      error: (result && result.error) || null,
    };
  },
};
