// StayOps — 채널별 실행 어댑터 모음(브라우저를 실제로 다루는 쪽).
'use strict';
const agoda = require('./agoda');
const yeogi = require('./yeogi');
const nol = require('./nol');
const kkulstay = require('./kkulstay');
const naver = require('./naver');

const LIST = [agoda, yeogi, nol, kkulstay, naver];
const byId = (id) => LIST.find((s) => s.id === id) || null;

module.exports = { LIST, byId };
