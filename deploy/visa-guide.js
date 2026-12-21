/* ============================================================================
   SMEAG 비자 안내 공용 로직 (2026-12-21) — 데스크톱 index.html · 모바일 m/ · 인포그래픽 공용
   ----------------------------------------------------------------------------
   목적: 4주 학생이 입교 전/졸업 후 필리핀 여행으로 무비자 체류일을 넘기는지 판정하고,
         비자 연장 마감일을 이민국(BI) 휴무일(토·일·필리핀 공휴일)을 피해 계산한다.
   실측(legacy.student_info 2025~): 입국일(DEPA)=수업시작일(주로 일), 종료일=토 →
         4주 = 28일 체류(입국·출국일 포함). 무비자 30일 대비 여유 2일.
   ⚠ 국적별 무비자 일수·공휴일은 참고값 — 최종은 필리핀 이민국(immigration.gov.ph) 공지 기준.
   ============================================================================ */
(function (G) {
  'use strict';

  // 국적별 무비자 체류일 (입국일 포함). null = 입국 전 비자 필요(확인).
  //   ext:false = 무비자 체류 연장 불가(사전 비자 필요)
  var VISA_RULES = {
    kor: { days: 30, ext: true },
    jap: { days: 30, ext: true },
    tha: { days: 30, ext: true },
    rus: { days: 30, ext: true },
    twa: { days: 14, ext: true, chk: 1 },  // 대만: 14일(시범 무비자 연장 운영) — 확인 필요
    vtn: { days: 21, ext: true },          // 베트남: ASEAN 21일
    chi: { days: 14, ext: false, chk: 1 }, // 중국: 14일 무비자(2026~, 연장·전환 불가) — 보통 사전 비자
    mgl: { days: null, ext: true, chk: 1 },// 몽골: 사전 비자 여부 확인
    om:  { days: 30, ext: true, chk: 1 },
    etc: { days: 30, ext: true, chk: 1 }
  };
  var FIRST_EXT_MAX = 59;    // 1차 연장 시 최대 총 체류일
  var ICARD_OVER = 59;       // 59일 초과 → 2차 연장 + ACR I-Card

  // 필리핀 공휴일
  //   nat: R=정규 공휴일, S=특별 휴무일(이민국 휴무) , T=이슬람 공휴일(날짜 미정·추정), L=세부 지역(학교 휴일)
  //   sch: CAPITAL 캠퍼스 수업 — 'NO'=휴강, 문자열=특별 수업(오전/오후)
  //   2027 국가 공휴일 = Proclamation No. 1427 s.2026 / 학교 = 2027 Holidays CAPITAL 포스터
  var HOLIDAYS = [
    { d: '2026-12-24', nat: 'S', ko: '크리스마스 이브', en: 'Christmas Eve' },
    { d: '2026-12-25', nat: 'R', ko: '크리스마스', en: 'Christmas Day' },
    { d: '2026-12-30', nat: 'R', ko: '리잘의 날', en: 'Rizal Day' },
    { d: '2026-12-31', nat: 'S', ko: '한 해 마지막 날', en: "New Year's Eve" },
    { d: '2027-01-01', nat: 'R', sch: 'NO', ko: '신정', en: "New Year's Day" },
    { d: '2027-01-18', nat: 'L', sch: 'TOEFL Preparation / Pronunciation', ko: '시눌룩 축제 다음 날', en: 'After Sinulog Festival' },
    { d: '2027-02-06', nat: 'S', ko: '춘절', en: 'Chinese New Year' },
    { d: '2027-02-25', nat: 'W', ko: 'EDSA 피플파워 기념일(특별 근무일)', en: 'EDSA People Power (special working day)' },
    { d: '2027-02-26', sch: 'Pattern English / Business English', ko: '피플파워 기념일(학교 휴일)', en: 'People Power Anniversary (school)' },
    { d: '2027-03-10', nat: 'T', ko: '이드 알피트르(추정·포고 미정)', en: "Eid'l Fitr (est., TBA)" },
    { d: '2027-03-12', sch: 'TOEFL Test Practices (R&W / L&S)', ko: '이드 알피트르(학교 휴일)', en: 'Eid al-Fitr (school)' },
    { d: '2027-03-25', nat: 'R', sch: 'NO', ko: '성목요일', en: 'Maundy Thursday' },
    { d: '2027-03-26', nat: 'R', sch: 'NO', ko: '성금요일', en: 'Good Friday' },
    { d: '2027-03-27', nat: 'S', ko: '성토요일', en: 'Black Saturday' },
    { d: '2027-04-09', nat: 'R', sch: 'TOEIC Test Tips / Idioms & Expressions', ko: '용맹의 날', en: 'Day of Valor' },
    { d: '2027-05-01', nat: 'R', ko: '노동절', en: 'Labor Day' },
    { d: '2027-05-17', nat: 'T', ko: '이드 알아드하(추정·포고 미정)', en: "Eid'l Adha (est., TBA)" },
    { d: '2027-05-21', sch: 'TOEFL Preparation / Pronunciation', ko: '이드 알아드하(학교 휴일)', en: 'Eid al-Adha (school)' },
    { d: '2027-06-12', nat: 'R', ko: '독립기념일', en: 'Independence Day' },
    { d: '2027-08-14', sch: 'NO', ko: 'SME-AG 창립 21주년', en: '21st SME-AG Founding Anniversary' },
    { d: '2027-08-21', nat: 'S', ko: '니노이 아키노의 날', en: 'Ninoy Aquino Day' },
    { d: '2027-08-27', sch: 'TOEFL Preparation / Pronunciation', ko: '국가 영웅의 날(학교 휴일)', en: 'National Heroes Day (school)' },
    { d: '2027-08-30', nat: 'R', ko: '국가 영웅의 날', en: 'National Heroes Day' },
    { d: '2027-10-29', sch: 'Speaking Master', ko: '만성절(학교 휴일)', en: 'All Saints Day (school)' },
    { d: '2027-11-01', nat: 'S', ko: '만성절', en: "All Saints' Day" },
    { d: '2027-11-02', nat: 'S', ko: '만령절', en: "All Souls' Day" },
    { d: '2027-11-26', sch: 'IELTS Practices', ko: '보니파시오의 날(학교 휴일)', en: 'Bonifacio Day (school)' },
    { d: '2027-11-30', nat: 'R', ko: '보니파시오의 날', en: 'Bonifacio Day' },
    { d: '2027-12-08', nat: 'S', ko: '원죄 없는 잉태 대축일', en: 'Immaculate Conception' },
    { d: '2027-12-24', nat: 'S', sch: 'NO', ko: '크리스마스 이브', en: 'Christmas Eve' },
    { d: '2027-12-25', nat: 'R', ko: '크리스마스', en: 'Christmas Day' },
    { d: '2027-12-30', nat: 'R', sch: 'Vocabulary Class / Pattern English', ko: '리잘의 날', en: 'Rizal Day' },
    { d: '2027-12-31', nat: 'S', sch: 'NO', ko: '한 해 마지막 날', en: "New Year's Eve" }
  ];
  var BYDATE = {};
  HOLIDAYS.forEach(function (h) { (BYDATE[h.d] = BYDATE[h.d] || []).push(h); });

  var RE = /^\d{4}-\d\d-\d\d$/;
  function ok(d) { return RE.test(d || ''); }
  function ms(d) { return Date.parse(d + 'T00:00:00Z'); }
  function add(d, n) { return new Date(ms(d) + n * 864e5).toISOString().slice(0, 10); }
  function diff(a, b) { return Math.round((ms(b) - ms(a)) / 864e5); }
  function dow(d) { return new Date(ms(d)).getUTCDay(); }
  var DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function today() { return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }

  // 이민국(BI) 휴무일: 토·일 + 정규/특별 공휴일(+이슬람 추정일은 휴무 가능으로 취급)
  function biClosed(d) {
    var w = dow(d); if (w === 0 || w === 6) return true;
    return (BYDATE[d] || []).some(function (h) { return h.nat === 'R' || h.nat === 'S' || h.nat === 'T'; });
  }
  function prevBizDay(d) { var x = d, i = 0; while (biClosed(x) && i++ < 20) x = add(x, -1); return x; }
  function bizDaysBefore(d, n) { var x = d, k = 0, i = 0; while (k < n && i++ < 60) { x = add(x, -1); if (!biClosed(x)) k++; } return x; }
  function holidaysIn(a, b) { return HOLIDAYS.filter(function (h) { return h.d >= a && h.d <= b && h.nat !== 'W'; }); }

  /* 계산
     in: {nat, arr(필리핀 입국), dep(필리핀 출국), cs(수업 시작), ce(수업 종료), days(무비자 일수 수동)}
     out: {stay, vf, expiry, need:'ok'|'ext1'|'ext2'|'visa'|'noext'|'unknown', deadline, apply, pre, post, hol:[], flags:[]} */
  function calc(o) {
    o = o || {};
    var rule = VISA_RULES[String(o.nat || '').toLowerCase()] || VISA_RULES.etc;
    var arr = ok(o.arr) ? o.arr : (ok(o.cs) ? o.cs : '');
    var dep = ok(o.dep) ? o.dep : (ok(o.ce) ? o.ce : '');
    var r = { rule: rule, arr: arr, dep: dep, hol: [], flags: [] };
    if (!arr || !dep || dep < arr) { r.need = 'unknown'; return r; }
    r.stay = diff(arr, dep) + 1;
    r.vf = (o.days != null && o.days !== '' && !isNaN(+o.days)) ? +o.days : rule.days;
    r.pre = ok(o.cs) ? Math.max(0, diff(arr, o.cs)) : 0;     // 입교 전 여행 일수
    r.post = ok(o.ce) ? Math.max(0, diff(o.ce, dep)) : 0;    // 졸업 후 여행 일수
    if (r.vf == null) { r.need = 'visa'; }
    else {
      r.expiry = add(arr, r.vf - 1);
      r.spare = r.vf - r.stay;
      if (r.stay <= r.vf) r.need = 'ok';
      else if (!rule.ext && o.days == null) r.need = 'noext';
      else if (r.stay <= FIRST_EXT_MAX) r.need = 'ext1';
      else r.need = 'ext2';
      if (r.need === 'ext1' || r.need === 'ext2') {
        r.deadline = prevBizDay(r.expiry);              // 무비자 만료 전 마지막 BI 영업일
        r.apply = bizDaysBefore(r.deadline, 5);         // 행정팀 접수 권장일(영업일 5일 전)
        if (r.apply < arr) r.apply = arr;
        if (r.deadline !== r.expiry) r.flags.push('expiry_closed');
      }
    }
    r.hol = holidaysIn(arr, dep);
    [['arr', arr], ['dep', dep], ['cs', o.cs], ['ce', o.ce], ['expiry', r.expiry]].forEach(function (p) {
      if (p[1] && BYDATE[p[1]]) r.flags.push(p[0] + '_holiday');
    });
    return r;
  }

  function fmt(d, lang) {
    if (!ok(d)) return '—';
    return d + ' (' + (lang === 'ko' ? ['일', '월', '화', '수', '목', '금', '토'][dow(d)] : DOW[dow(d)].charAt(0) + DOW[dow(d)].slice(1).toLowerCase()) + ')';
  }
  function holName(h, lang) { return lang === 'ko' ? h.ko : h.en; }
  function natKind(h, lang) {
    var m = { R: ['정규 공휴일·이민국 휴무', 'Regular holiday · BI closed'], S: ['특별 휴무일·이민국 휴무', 'Special non-working · BI closed'],
              T: ['이슬람 공휴일(날짜 미정)', 'Islamic holiday (date TBA)'], L: ['세부 지역 행사', 'Cebu local'], W: ['특별 근무일', 'Special working day'] };
    var x = m[h.nat]; return x ? (lang === 'ko' ? x[0] : x[1]) : (lang === 'ko' ? '학교 휴일' : 'School holiday');
  }
  function schText(h, lang) {
    if (!h.sch) return '';
    return h.sch === 'NO' ? (lang === 'ko' ? '휴강' : 'No classes') : (lang === 'ko' ? '특별수업: ' : 'Special class: ') + h.sch;
  }
  var NEED = {
    ok: ['연장 불필요', 'No extension needed', 'good'],
    ext1: ['1차 비자 연장 필요', '1st visa extension needed', 'warn'],
    ext2: ['연장 + ACR I-Card 필요', 'Extension + ACR I-Card needed', 'bad'],
    noext: ['무비자 연장 불가 · 사전 비자', 'Not extendible · visa required', 'bad'],
    visa: ['입국 비자 확인 필요', 'Check entry visa', 'bad'],
    unknown: ['날짜 입력 필요', 'Enter dates', 'neutral']
  };
  function needLabel(n, lang) { var x = NEED[n] || NEED.unknown; return lang === 'ko' ? x[0] : x[1]; }
  function needCls(n) { return (NEED[n] || NEED.unknown)[2]; }

  // 학생에게 보낼 안내문
  function message(name, r, lang) {
    var ko = lang === 'ko', L = [];
    var nm = name || (ko ? '학생' : 'Student');
    if (r.need === 'unknown') return ko ? '필리핀 입국일·출국일을 입력해 주세요.' : 'Please enter the Philippine arrival and departure dates.';
    L.push(ko ? '[SMEAG 비자 안내] ' + nm + '님' : '[SMEAG Visa Notice] Dear ' + nm + ',');
    L.push(ko ? '· 필리핀 체류: ' + fmt(r.arr, 'ko') + ' 입국 → ' + fmt(r.dep, 'ko') + ' 출국, 총 ' + r.stay + '일(입국·출국일 포함)'
              : '· Stay in the Philippines: arrive ' + fmt(r.arr) + ' → depart ' + fmt(r.dep) + ', ' + r.stay + ' days in total (arrival & departure days included)');
    if (r.pre || r.post) L.push(ko ? '· 여행: 입교 전 ' + r.pre + '일 / 졸업 후 ' + r.post + '일' : '· Travel: ' + r.pre + ' day(s) before the course / ' + r.post + ' day(s) after');
    if (r.need === 'visa') {
      L.push(ko ? '· 이 국적은 입국 전 비자가 필요할 수 있습니다. 출국 전 필리핀 대사관에서 반드시 확인해 주세요.' : '· Your nationality may need a visa before entry. Please confirm with the Philippine embassy before you fly.');
    } else {
      L.push(ko ? '· 무비자 체류 가능: ' + r.vf + '일 → ' + fmt(r.expiry, 'ko') + '까지' : '· Visa-free stay: ' + r.vf + ' days → until ' + fmt(r.expiry));
      if (r.need === 'ok') {
        L.push(ko ? '✅ 비자 연장 없이 체류 가능합니다 (여유 ' + r.spare + '일). 일정이 바뀌어 ' + fmt(r.expiry, 'ko') + ' 이후 출국하게 되면 꼭 행정팀에 알려 주세요.'
                  : '✅ No visa extension is needed (' + r.spare + ' day(s) to spare). If your plan changes and you leave after ' + fmt(r.expiry) + ', please tell the office.');
      } else if (r.need === 'noext') {
        L.push(ko ? '⛔ 무비자 기간을 넘기며 이 국적은 무비자 연장이 되지 않습니다. 입국 전에 비자를 발급받아 주세요.' : '⛔ Your stay exceeds the visa-free period and it cannot be extended. Please obtain a visa before arrival.');
      } else {
        L.push(ko ? '⚠ 무비자 기간을 ' + (r.stay - r.vf) + '일 초과하므로 비자 연장이 필요합니다.' : '⚠ Your stay exceeds the visa-free period by ' + (r.stay - r.vf) + ' day(s), so a visa extension is required.');
        L.push(ko ? '· 연장 마감(이민국 영업일 기준): ' + fmt(r.deadline, 'ko') + ' / 행정팀 접수 권장: ' + fmt(r.apply, 'ko') + '까지 여권 제출'
                  : '· Extension deadline (Immigration working day): ' + fmt(r.deadline) + ' / Please hand your passport to the office by ' + fmt(r.apply));
        if (r.need === 'ext2') L.push(ko ? '· 총 체류 59일 초과 → 추가 연장과 ACR I-Card 발급이 필요합니다.' : '· Over 59 days in total → a further extension and an ACR I-Card are required.');
        L.push(ko ? '· 무비자 기간을 넘기면 출국 시 공항에서 오버스테이 벌금이 부과되고 출국이 지연될 수 있습니다.' : '· Overstaying leads to fines at the airport and may delay your departure.');
      }
    }
    var closed = r.hol.filter(function (h) { return h.nat === 'R' || h.nat === 'S' || h.nat === 'T'; });
    if (closed.length) L.push((ko ? '· 체류 중 필리핀 공휴일(이민국 휴무): ' : '· Philippine holidays during your stay (Immigration closed): ')
      + closed.map(function (h) { return h.d.slice(5) + ' ' + holName(h, lang); }).join(', '));
    var sch = r.hol.filter(function (h) { return h.sch; });
    if (sch.length) L.push((ko ? '· 학교 휴일·특별수업: ' : '· School holidays / special classes: ')
      + sch.map(function (h) { return h.d.slice(5) + ' ' + schText(h, lang); }).join(', '));
    L.push(ko ? '※ 비자 규정은 필리핀 이민국 공지에 따라 바뀔 수 있습니다.' : '※ Visa rules may change according to the Philippine Bureau of Immigration.');
    return L.join('\n');
  }

  // 학생별 실제 입국·출국일(여행 포함) 저장: /api/visa(공유) → 실패 시 이 브라우저(localStorage)
  var LS = 'smeag-visa-travel';
  function lsAll() { try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { return {}; } }
  var store = {
    shared: false, map: lsAll(),
    load: function () {
      var self = this;
      return fetch('/api/visa?op=list', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (j && j.ok && j.rows) {
            // 공유 저장소가 기준: 서버 목록으로 교체(다른 직원의 삭제도 반영).
            // 테이블 생성 전 이 브라우저에만 저장했던 항목은 서버로 1회 올리고 로컬 사본은 비운다.
            var local = lsAll(), srv = {};
            j.rows.forEach(function (x) { srv[x.s_idx] = x; });
            self.shared = true; self.map = srv;
            var up = Object.keys(local).filter(function (k) { return !srv[k]; });
            try { localStorage.removeItem(LS); } catch (e) { /* noop */ }
            return Promise.all(up.map(function (k) { return self.save(k, local[k]); })).then(function () { return self.map; });
          }
          return self.map;
        }).catch(function () { return self.map; });
    },
    get: function (sid) { return this.map[sid] || null; },
    save: function (sid, row) {
      var self = this; row = row || {};
      var clean = { ph_arrival: ok(row.ph_arrival) ? row.ph_arrival : '', ph_departure: ok(row.ph_departure) ? row.ph_departure : '', memo: String(row.memo || '').slice(0, 300) };
      if (!clean.ph_arrival && !clean.ph_departure && !clean.memo) delete self.map[sid]; else self.map[sid] = clean;
      var all = lsAll(); if (self.map[sid]) all[sid] = clean; else delete all[sid];
      try { localStorage.setItem(LS, JSON.stringify(all)); } catch (e) { /* noop */ }
      return fetch('/api/visa', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'save', sidx: +sid, row: clean }) })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          self.shared = !!(j && j.ok);
          // 서버 저장 성공 → 로컬 사본은 지운다(남겨 두면 다른 직원이 지운 항목이 다음 load 때 되살아남)
          if (self.shared) { var a = lsAll(); delete a[sid]; try { localStorage.setItem(LS, JSON.stringify(a)); } catch (e) { /* noop */ } }
          return self.shared;
        })
        .catch(function () { self.shared = false; return false; });
    }
  };

  G.SMEAG_VISA = {
    RULES: VISA_RULES, HOLIDAYS: HOLIDAYS, BYDATE: BYDATE, calc: calc, message: message, store: store,
    fmt: fmt, holName: holName, natKind: natKind, schText: schText, needLabel: needLabel, needCls: needCls,
    biClosed: biClosed, add: add, diff: diff, today: today, ok: ok
  };
})(typeof window !== 'undefined' ? window : this);
