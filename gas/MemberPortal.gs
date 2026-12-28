/**
 * Fortune Labo ─ 会員ページ（ID照会ログイン → スコア・評定を返す）
 * ----------------------------------------------------------------------
 * 会員番号 ＋ 暗証番号（4桁）で会員DBを照合し、本人のスコア/評定を返す。
 * 認証は簡易（ID照会方式）。将来的に LINE ログインへ差し替え可能。
 *
 * 依存：CoursePayment.gs の cpApi_/cpQuery_/cpText_/cpNorm_ と CP_MEMBER_DB、
 *       Code.gs の jsonOutput。
 * ----------------------------------------------------------------------
 */

// 鑑定ロープレ評価DB（会員番号で照合・最新1件を返す）
const MP_EVAL_DB = '3cc76a17-0aae-81aa-a916-f611abe889b2';
const MP_EVAL_ITEMS = ['声・話し方', '聞く姿勢', '言葉選び', '鑑定の流れ', '鑑定内容', '安心感'];

// 参加記録DB（会員の定例会・セミナー等の参加履歴＝スタンプ）
const MP_PART_DB = '3a776a17-0aae-8123-89ea-dbd65a7295e7';
// お題回答DB（今週の題材への読み解き投稿）
const MP_ANSWER_DB = '3d276a17-0aae-81c2-8f3a-cf6a1b4f0eb8';
// モニター応募DB
const MP_MONITOR_DB = '3d276a17-0aae-8151-9fb1-cf73d0219950';
// クイズDB / クイズ結果DB（週次スコア）
const MP_QUIZ_DB = '3d276a17-0aae-819f-b797-f0aad61dfac1';
const MP_QUIZRES_DB = '3d276a17-0aae-8192-ac37-da9927a78fb9';
const MP_QUIZ_PASS = 0.8; // 合格ライン（80%）

/** 今週の月曜日（yyyy-MM-dd）を週キーにする */
function mpWeekKey_() {
  const now = new Date();
  const day = (now.getDay() + 6) % 7; // 月曜=0
  const mon = new Date(now);
  mon.setDate(now.getDate() - day);
  return Utilities.formatDate(mon, 'Asia/Tokyo', 'yyyy-MM-dd');
}

/** 会員の今週のクイズスコア（占術別）を返す */
function mpQuizScores_(memberNo) {
  try {
    const week = mpWeekKey_();
    const b = cpApi_('databases/' + MP_QUIZRES_DB + '/query', 'post', {
      page_size: 50,
      filter: { and: [
        { property: '会員番号', rich_text: { equals: memberNo } },
        { property: '週', rich_text: { equals: week } },
      ] },
    });
    return (b.results || []).map(function (r) {
      const p = r.properties;
      const num = function (k) { return (p[k] && typeof p[k].number === 'number') ? p[k].number : 0; };
      return {
        art: (p['占術'] && p['占術'].select) ? p['占術'].select.name : '',
        rate: Math.round(num('正答率') * 100),
        correct: num('正答数'),
        total: num('出題数'),
        passed: !!(p['合格'] && p['合格'].checkbox),
      };
    });
  } catch (e) { return []; }
}

/**
 * クイズ採点（quiz_grade）：占術のクイズを採点し、今週のベストを保存
 * @param {{memberNo,pin,art, answers:{[qId]:'1'|'2'|'3'|'4'}}} data
 */
function handleQuizGrade(data) {
  const art = String(data.art || '').trim();
  const answers = data.answers || {};
  if (!art) throw new Error('占術が指定されていません。');
  const hit = mpFindMember_(data.memberNo, data.pin);

  const body = cpApi_('databases/' + MP_QUIZ_DB + '/query', 'post', {
    page_size: 100,
    filter: { and: [
      { property: '占術', select: { equals: art } },
      { property: '公開', checkbox: { equals: true } },
    ] },
    sorts: [{ property: '表示順', direction: 'ascending' }],
  });
  const results = [];
  let correct = 0, total = 0;
  (body.results || []).forEach(function (r) {
    const p = r.properties;
    if (!Object.prototype.hasOwnProperty.call(answers, r.id)) return;
    total++;
    const ans = (p['正解'] && p['正解'].select) ? p['正解'].select.name : '';
    const ok = String(answers[r.id]) === ans;
    if (ok) correct++;
    results.push({ id: r.id, correct: ok, answer: ans, explain: cpText_(p['解説']) });
  });
  if (total === 0) throw new Error('回答がありません。');
  const rate = correct / total;
  const passed = rate >= MP_QUIZ_PASS;

  // 今週のベストを保存（既存があり今回が下回るなら更新しない）
  const week = mpWeekKey_();
  const no = cpText_(hit.properties['会員番号']);
  const props = {
    '正答数': { number: correct }, '出題数': { number: total },
    '正答率': { number: rate }, '合格': { checkbox: passed },
    '更新日': { date: { start: cpToday_() } },
  };
  const found = cpApi_('databases/' + MP_QUIZRES_DB + '/query', 'post', {
    page_size: 1,
    filter: { and: [
      { property: '会員番号', rich_text: { equals: no } },
      { property: '週', rich_text: { equals: week } },
      { property: '占術', select: { equals: art } },
    ] },
  });
  if (found.results && found.results.length) {
    const ex = found.results[0];
    const exRate = (ex.properties['正答率'] && typeof ex.properties['正答率'].number === 'number') ? ex.properties['正答率'].number : 0;
    if (rate >= exRate) cpApi_('pages/' + ex.id, 'patch', { properties: props });
  } else {
    cpApi_('pages', 'post', {
      parent: { database_id: MP_QUIZRES_DB },
      properties: Object.assign({
        '記録': { title: [{ text: { content: no + ' ' + week + ' ' + art } }] },
        '会員': { relation: [{ id: hit.id }] },
        '会員番号': { rich_text: [{ text: { content: no } }] },
        '週': { rich_text: [{ text: { content: week } }] },
        '占術': { select: { name: art } },
      }, props),
    });
  }
  return jsonOutput({ status: 'ok', correct: correct, total: total, rate: Math.round(rate * 100), passed: passed, results: results, week: week });
}

/** その会員の参加記録（新しい順）。イベント名は関連ページから取得 */
function mpStamps_(memberPageId) {
  try {
    const body = cpApi_('databases/' + MP_PART_DB + '/query', 'post', {
      page_size: 100,
      filter: { property: '会員', relation: { contains: memberPageId } },
      sorts: [{ property: '開催日', direction: 'descending' }],
    });
    return (body.results || []).map(function (r) {
      const p = r.properties;
      let evName = '';
      const evRel = (p['イベント'] && p['イベント'].relation) ? p['イベント'].relation : [];
      if (evRel.length) {
        try { evName = cpText_(cpApi_('pages/' + evRel[0].id).properties['イベント名']); } catch (e) {}
      }
      return {
        eventId: evRel.length ? evRel[0].id : '',
        event: evName || cpText_(p['記録']),
        type: (p['種別'] && p['種別'].select) ? p['種別'].select.name : '',
        date: (p['開催日'] && p['開催日'].date) ? p['開催日'].date.start : '',
        status: (p['状態'] && p['状態'].select) ? p['状態'].select.name : '',
      };
    });
  } catch (e) {
    return [];
  }
}

/** その会員の最新評価を1件返す（無ければ null） */
function mpLatestEval_(memberNo) {
  try {
    const body = cpApi_('databases/' + MP_EVAL_DB + '/query', 'post', {
      page_size: 1,
      filter: { property: '会員番号', rich_text: { equals: memberNo } },
      sorts: [{ property: '評価日', direction: 'descending' }],
    });
    if (!body.results || !body.results.length) return null;
    const p = body.results[0].properties;
    const num = function (k) { return (p[k] && typeof p[k].number === 'number') ? p[k].number : null; };
    const scores = {};
    MP_EVAL_ITEMS.forEach(function (k) { scores[k] = num(k); });
    return {
      date: (p['評価日'] && p['評価日'].date) ? p['評価日'].date.start : '',
      evaluator: cpText_(p['評価者']),
      scores: scores,
      comment: cpText_(p['総合コメント']),
    };
  } catch (e) {
    return null;
  }
}

/** ロールアップ値を数値で取り出す（number型 / array合計 の両対応） */
function mpRollupNumber_(prop) {
  if (!prop || prop.type !== 'rollup' || !prop.rollup) return null;
  const r = prop.rollup;
  if (typeof r.number === 'number') return r.number;
  if (Array.isArray(r.array)) {
    let sum = 0, found = false;
    r.array.forEach(function (it) {
      if (it && typeof it.number === 'number') { sum += it.number; found = true; }
    });
    return found ? sum : null;
  }
  return null;
}

/**
 * 会員番号＋暗証番号で会員を照合して会員ページを返す（不一致は例外）。
 * ログイン／予約／出席確認で共通利用。
 */
function mpFindMember_(no, pin) {
  const n = String(no || '').trim();
  const p = String(pin || '').trim();
  if (!n || !p) throw new Error('会員番号と暗証番号を入力してください。');

  const members = cpQuery_(CP_MEMBER_DB);
  let hit = null;
  for (let i = 0; i < members.length; i++) {
    if (cpNorm_(cpText_(members[i].properties['会員番号'])) === cpNorm_(n)) { hit = members[i]; break; }
  }
  // 会員番号・暗証番号のどちらが違うかは明かさない（総当たり対策）
  const ngMsg = '会員番号または暗証番号が正しくありません。';
  if (!hit) throw new Error(ngMsg);

  const savedPin = cpText_(hit.properties['暗証番号']).trim();
  if (!savedPin) throw new Error('この会員には暗証番号が未設定です。運営にお問い合わせください。');
  if (savedPin !== p) throw new Error(ngMsg);
  return hit;
}

/** 同一会員×同一イベントの参加記録を1件返す（無ければ null） */
function mpFindPart_(memberId, eventId) {
  const b = cpApi_('databases/' + MP_PART_DB + '/query', 'post', {
    page_size: 1,
    filter: {
      and: [
        { property: '会員', relation: { contains: memberId } },
        { property: 'イベント', relation: { contains: eventId } },
      ],
    },
  });
  return (b.results && b.results.length) ? b.results[0] : null;
}

/** イベントページから基本情報を取り出す */
function mpEventInfo_(eventId) {
  const ev = cpApi_('pages/' + eventId);
  const ep = ev.properties;
  return {
    page: ev,
    name: cpText_(ep['イベント名']),
    type: (ep['種別'] && ep['種別'].select) ? ep['種別'].select.name : '',
    date: (ep['開催日'] && ep['開催日'].date) ? ep['開催日'].date.start : '',
    secret: cpText_(ep['合言葉']).trim(),
  };
}

/** 参加記録を1件作成する（状態＝申込 or 出席） */
function mpCreatePart_(memberId, ev, status) {
  const props = {
    '記録': { title: [{ text: { content: ev.name || 'イベント' } }] },
    '会員': { relation: [{ id: memberId }] },
    'イベント': { relation: [{ id: ev.pageId }] },
    '状態': { select: { name: status } },
    '取込元': { select: { name: '会員ページ' } },
  };
  if (ev.type) props['種別'] = { select: { name: ev.type } };
  if (ev.date) props['開催日'] = { date: { start: ev.date } };
  cpApi_('pages', 'post', { parent: { database_id: MP_PART_DB }, properties: props });
}

/**
 * イベント予約（event_reserve）：参加記録に「申込」を作成
 * @param {{memberNo:string, pin:string, eventId:string}} data
 */
function handleEventReserve(data) {
  const eventId = String(data.eventId || '').trim();
  if (!eventId) throw new Error('イベントが指定されていません。');
  const hit = mpFindMember_(data.memberNo, data.pin);
  const info = mpEventInfo_(eventId);
  info.pageId = eventId;

  const existing = mpFindPart_(hit.id, eventId);
  if (existing) {
    const st = (existing.properties['状態'] && existing.properties['状態'].select)
      ? existing.properties['状態'].select.name : '';
    return jsonOutput({ status: 'ok', reserved: true, already: true, state: st, event: info.name });
  }
  mpCreatePart_(hit.id, info, '申込');
  return jsonOutput({ status: 'ok', reserved: true, state: '申込', event: info.name });
}

/**
 * 予約キャンセル（event_cancel）：申込の参加記録を削除（アーカイブ）
 * ※すでに出席済みのものはキャンセル不可
 * @param {{memberNo:string, pin:string, eventId:string}} data
 */
function handleEventCancel(data) {
  const eventId = String(data.eventId || '').trim();
  if (!eventId) throw new Error('イベントが指定されていません。');
  const hit = mpFindMember_(data.memberNo, data.pin);
  const existing = mpFindPart_(hit.id, eventId);
  if (!existing) throw new Error('この予約は見つかりませんでした。');
  const st = (existing.properties['状態'] && existing.properties['状態'].select)
    ? existing.properties['状態'].select.name : '';
  if (st === '出席') throw new Error('すでに出席済みのため取り消せません。');
  cpApi_('pages/' + existing.id, 'patch', { archived: true });
  return jsonOutput({ status: 'ok', cancelled: true });
}

/**
 * 出席確認（event_checkin）：合言葉を照合し参加記録を「出席」に
 * @param {{memberNo:string, pin:string, eventId:string, code:string}} data
 */
function handleEventCheckin(data) {
  const eventId = String(data.eventId || '').trim();
  const code = String(data.code || '').trim();
  if (!eventId) throw new Error('イベントが指定されていません。');
  if (!code) throw new Error('合言葉を入力してください。');
  const hit = mpFindMember_(data.memberNo, data.pin);
  const info = mpEventInfo_(eventId);
  info.pageId = eventId;
  if (!info.secret) throw new Error('このイベントはまだ合言葉が設定されていません。');
  if (cpNorm_(info.secret) !== cpNorm_(code)) throw new Error('合言葉が正しくありません。');

  const existing = mpFindPart_(hit.id, eventId);
  if (existing) {
    cpApi_('pages/' + existing.id, 'patch', { properties: { '状態': { select: { name: '出席' } } } });
  } else {
    mpCreatePart_(hit.id, info, '出席');
  }
  return jsonOutput({ status: 'ok', attended: true, event: info.name });
}

/**
 * 今週の題材への読み解き投稿（submit_reading）
 * @param {{memberNo:string, pin:string, themeId:string, content:string, penName:string, publicOk:boolean}} data
 */
function handleSubmitReading(data) {
  const themeId = String(data.themeId || '').trim();
  const content = String(data.content || '').trim();
  if (!themeId) throw new Error('お題が指定されていません。');
  if (!content) throw new Error('読み解きを入力してください。');
  const hit = mpFindMember_(data.memberNo, data.pin);
  const pen = String(data.penName || '').trim()
    || cpText_(hit.properties['占い師名'])
    || cpText_(hit.properties['氏名'])
    || '匿名';
  cpApi_('pages', 'post', {
    parent: { database_id: MP_ANSWER_DB },
    properties: {
      '回答': { title: [{ text: { content: pen + 'の読み解き' } }] },
      'お題': { relation: [{ id: themeId }] },
      '会員': { relation: [{ id: hit.id }] },
      'ペンネーム': { rich_text: [{ text: { content: pen.slice(0, 200) } }] },
      '鑑定内容': { rich_text: [{ text: { content: content.slice(0, 1900) } }] },
      '公開可': { checkbox: !!data.publicOk },
      '投稿日': { date: { start: cpToday_() } },
    },
  });
  return jsonOutput({ status: 'ok' });
}

/**
 * 無料鑑定モニター応募（monitor_apply）※会員でなくても応募可
 * @param {{penName,birth,worry,gender,age,pref,birthtime,consent}} data
 */
function handleMonitorApply(data) {
  const pen = String(data.penName || '').trim();
  const birth = String(data.birth || '').trim();
  const worry = String(data.worry || '').trim();
  if (!pen || !birth || !worry) throw new Error('必須項目を入力してください。');
  if (!data.consent) throw new Error('公開への同意が必要です。');
  const rt = function (s) { return { rich_text: [{ text: { content: String(s || '').slice(0, 1900) } }] }; };
  const props = {
    '応募': { title: [{ text: { content: pen.slice(0, 200) } }] },
    'ペンネーム': rt(pen), '生年月日': rt(birth), '悩み・背景': rt(worry),
    '都道府県': rt(data.pref), '年齢': rt(data.age), '出生時間': rt(data.birthtime),
    '全公開に同意': { checkbox: true },
    '応募日': { date: { start: cpToday_() } },
    'ステータス': { select: { name: '応募' } },
  };
  if (data.gender) props['性別'] = { select: { name: String(data.gender) } };
  cpApi_('pages', 'post', { parent: { database_id: MP_MONITOR_DB }, properties: props });
  try { notifyAdminLine_('【モニター応募】' + pen + '（' + birth + '）\n' + worry.slice(0, 120)); } catch (e) {}
  return jsonOutput({ status: 'ok' });
}

/**
 * 対応占術の更新（member_update_arts）：会員が自分の占術を設定
 * @param {{memberNo:string, pin:string, arts:string[]}} data
 */
function handleMemberUpdateArts(data) {
  const hit = mpFindMember_(data.memberNo, data.pin);
  const raw = Array.isArray(data.arts) ? data.arts : [];
  // 整形：前後空白除去・空除去・重複除去・30件/各50文字まで
  const seen = {};
  const arts = [];
  raw.forEach(function (a) {
    const s = String(a || '').trim().slice(0, 50);
    if (s && !seen[s]) { seen[s] = true; arts.push(s); }
  });
  cpApi_('pages/' + hit.id, 'patch', {
    properties: { '占術': { multi_select: arts.slice(0, 30).map(function (n) { return { name: n }; }) } },
  });
  return jsonOutput({ status: 'ok', arts: arts });
}

/**
 * 会員ログイン（member_login）
 * @param {{memberNo:string, pin:string}} data
 */
function handleMemberLogin(data) {
  const no = String(data.memberNo || '').trim();
  // ログイン履歴（LoginLog.gs）。via = 'login'（ログインボタン）| 'refresh'（予約・出席後の再取得）| 'quiz'
  const via = String(data.via || '');
  let hit;
  try {
    hit = mpFindMember_(no, data.pin);
  } catch (e) {
    if (no) llRecord_(no, null, false, via);
    throw e;
  }
  llRecord_(no, hit, true, via);
  const p = hit.properties;
  const multi = function (key) {
    return (p[key] && p[key].multi_select ? p[key].multi_select : []).map(function (o) { return o.name; });
  };
  const sel = function (key) {
    return p[key] && p[key].select ? p[key].select.name : '';
  };

  // 受講講座（リレーション）→ 講座名
  const courseIds = (p['受講講座'] && p['受講講座'].relation ? p['受講講座'].relation : []).map(function (r) { return r.id; });
  const courses = courseIds.map(function (id) {
    try { return cpText_(cpApi_('pages/' + id).properties['講座名']); } catch (e) { return null; }
  }).filter(Boolean);

  return jsonOutput({
    status: 'ok',
    name: cpText_(p['氏名']),
    tellerName: cpText_(p['占い師名']),
    memberNo: cpText_(p['会員番号']),
    memberStatus: sel('会員ステータス'),
    coupon: (p['クーポン残高'] && typeof p['クーポン残高'].number === 'number') ? p['クーポン残高'].number : 0,
    arts: multi('占術'),
    titles: multi('称号'),
    certs: multi('認定/テスト'),
    courses: courses,
    stamps: mpStamps_(hit.id),
    quizWeek: mpWeekKey_(),
    quizScores: mpQuizScores_(cpText_(p['会員番号']) || no),
    evaluation: mpLatestEval_(cpText_(p['会員番号']) || no),
  });
}

/** 【動作確認用】会員番号＋暗証番号でログインを試す */
function testMemberLogin() {
  const out = handleMemberLogin({ memberNo: 'BR-001', pin: '0000' });
  console.log(out.getContent());
}
