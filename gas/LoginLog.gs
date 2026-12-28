/**
 * Fortune Labo ─ 会員ページ ログイン履歴（スプレッドシート）＋ 毎朝 Notion へ集計反映
 * ----------------------------------------------------------------------
 * ・会員ページのログイン（member_login）のたびに、スプシ「ログ」シートへ1行追記する。
 *     日時 | 会員番号 | 氏名 | 占い師名 | 結果（成功/失敗） | 経路（ログイン/再読込/クイズ）
 *   ※ 暗証番号は記録しない。
 * ・毎朝5時（JST）に syncLoginStatsToNotion が動き、会員DBの
 *     「最終ログイン」（日付）・「30日ログイン回数」（数値）
 *   を更新する（値が変わった会員だけ書き込む）。数えるのは 結果=成功 かつ 経路=ログイン の行だけ。
 * ・400日より古い行は「アーカイブ」シートへ移す（ログシートが重くならないように）。
 *
 * 使い方（初回に1回だけ）：
 *   1) この LoginLog.gs を追加し、MemberPortal.gs を更新して保存
 *   2) 関数選択で setupLoginLog を選び「実行」→ 権限を許可
 *      → スプシ「Fortune Labo 会員ログイン履歴」を作成し、ID をスクリプトプロパティ
 *        LOGINLOG_SHEET_ID に保存、毎朝5時のトリガーを設定します（再実行しても重複しません）。
 *   3) ウェブアプリを「新バージョン」で再デプロイ
 *
 * 依存：CoursePayment.gs の cpApi_/cpQuery_/cpText_/cpNorm_ と CP_MEMBER_DB
 * ----------------------------------------------------------------------
 */

const LL_PROP_SHEET_ID = 'LOGINLOG_SHEET_ID';
const LL_SHEET = 'ログ';
const LL_ARCHIVE = 'アーカイブ';
const LL_HEADERS = ['日時', '会員番号', '氏名', '占い師名', '結果', '経路'];
const LL_TZ = 'Asia/Tokyo';
const LL_WINDOW_DAYS = 30; // 「30日ログイン回数」の集計期間
const LL_KEEP_DAYS = 400; // これより古い行はアーカイブへ
const LL_VIA = { login: 'ログイン', refresh: '再読込', quiz: 'クイズ', meishiki: '命式ツール' };
const LL_OK = '成功';
const LL_NG = '失敗';

/** ログシート（未セットアップなら null） */
function llSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(LL_PROP_SHEET_ID);
  if (!id) return null;
  return SpreadsheetApp.openById(id).getSheetByName(LL_SHEET);
}

/** スプシの数式として解釈されないようにする（入力値が = + - @ で始まる場合） */
function llSafe_(s) {
  const v = String(s == null ? '' : s).slice(0, 60);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

/**
 * ログイン1回分を記録する。記録に失敗してもログイン自体は止めない。
 * @param {string} memberNo 入力された会員番号
 * @param {Object|null} member 照合できた会員ページ（失敗時は null）
 * @param {boolean} ok 成功/失敗
 * @param {string} via 'login' | 'refresh' | 'quiz'
 */
function llRecord_(memberNo, member, ok, via) {
  try {
    const sh = llSheet_();
    if (!sh) return;
    const p = member ? member.properties : null;
    sh.appendRow([
      new Date(),
      llSafe_(String(memberNo || '').trim()),
      p ? llSafe_(cpText_(p['氏名'])) : '',
      p ? llSafe_(cpText_(p['占い師名'])) : '',
      ok ? LL_OK : LL_NG,
      LL_VIA[via] || '不明',
    ]);
  } catch (e) {
    console.warn('ログイン履歴の記録に失敗: ' + e);
  }
}

/** 【初回のみ実行】スプシ作成＋スクリプトプロパティ保存＋毎朝5時トリガー */
function setupLoginLog() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(LL_PROP_SHEET_ID);
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create('Fortune Labo 会員ログイン履歴');
    ss.setSpreadsheetTimeZone(LL_TZ);
    props.setProperty(LL_PROP_SHEET_ID, ss.getId());
  }

  let sh = ss.getSheetByName(LL_SHEET);
  if (!sh) {
    sh = ss.getSheets()[0];
    if (sh.getLastRow() > 0) sh = ss.insertSheet(LL_SHEET);
    else sh.setName(LL_SHEET);
  }
  if (sh.getLastRow() === 0) {
    sh.appendRow(LL_HEADERS);
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('yyyy/MM/dd HH:mm:ss');
  }

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncLoginStatsToNotion') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncLoginStatsToNotion')
    .timeBased().everyDays(1).atHour(5).inTimezone(LL_TZ).create();

  console.log('✅ ログイン履歴のセットアップ完了');
  console.log('ログイン履歴スプシ: ' + ss.getUrl());
  console.log('毎朝5時に syncLoginStatsToNotion が会員DBを更新します。');
}

/** 【毎朝5時】ログを集計して会員DBの「最終ログイン」「30日ログイン回数」を更新 */
function syncLoginStatsToNotion() {
  const sh = llSheet_();
  if (!sh) throw new Error('ログイン履歴が未セットアップです。setupLoginLog を実行してください。');

  const now = new Date();
  const since = new Date(now.getTime() - LL_WINDOW_DAYS * 86400000);
  const stats = {}; // 正規化した会員番号 → { last: Date, count: number }

  const lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    sh.getRange(2, 1, lastRow - 1, LL_HEADERS.length).getValues().forEach(function (r) {
      if (r[4] !== LL_OK || r[5] !== LL_VIA.login) return;
      const d = r[0] instanceof Date ? r[0] : new Date(r[0]);
      if (isNaN(d.getTime())) return;
      const key = cpNorm_(r[1]);
      if (!key) return;
      const s = stats[key] || (stats[key] = { last: d, count: 0 });
      if (d > s.last) s.last = d;
      if (d >= since) s.count++;
    });
  }

  let updated = 0;
  cpQuery_(CP_MEMBER_DB).forEach(function (m) {
    const p = m.properties;
    const key = cpNorm_(cpText_(p['会員番号']));
    if (!key) return;
    const curDate = (p['最終ログイン'] && p['最終ログイン'].date) ? p['最終ログイン'].date.start : null;
    const curCnt = (p['30日ログイン回数'] && typeof p['30日ログイン回数'].number === 'number')
      ? p['30日ログイン回数'].number : null;
    const s = stats[key];
    // 一度もログイン記録がない会員は空欄のまま（「記録なし」と「0回」を区別する）
    if (!s && curDate === null && curCnt === null) return;

    const next = {};
    if (s) {
      const d = Utilities.formatDate(s.last, LL_TZ, 'yyyy-MM-dd');
      if (d !== curDate) next['最終ログイン'] = { date: { start: d } };
    }
    const cnt = s ? s.count : 0;
    if (cnt !== curCnt) next['30日ログイン回数'] = { number: cnt };

    if (Object.keys(next).length) {
      cpApi_('pages/' + m.id, 'patch', { properties: next });
      updated++;
      Utilities.sleep(350); // Notion API の毎秒3回制限に合わせる
    }
  });

  llArchiveOld_(sh);
  console.log('会員DBのログイン集計を更新: ' + updated + '件');
}

/** 400日より古い行を「アーカイブ」シートへ移す（行は時系列順に追記される前提） */
function llArchiveOld_(sh) {
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  const cutoff = new Date(Date.now() - LL_KEEP_DAYS * 86400000);
  const dates = sh.getRange(2, 1, lastRow - 1, 1).getValues();
  let n = 0;
  while (n < dates.length) {
    const d = dates[n][0] instanceof Date ? dates[n][0] : new Date(dates[n][0]);
    if (!isNaN(d.getTime()) && d >= cutoff) break;
    n++;
  }
  if (n === 0) return;

  const ss = sh.getParent();
  let ar = ss.getSheetByName(LL_ARCHIVE);
  if (!ar) {
    ar = ss.insertSheet(LL_ARCHIVE);
    ar.appendRow(LL_HEADERS);
    ar.setFrozenRows(1);
    ar.getRange('A:A').setNumberFormat('yyyy/MM/dd HH:mm:ss');
  }
  const rows = sh.getRange(2, 1, n, LL_HEADERS.length).getValues();
  ar.getRange(ar.getLastRow() + 1, 1, n, LL_HEADERS.length).setValues(rows);
  sh.deleteRows(2, n);
  console.log('アーカイブへ移動: ' + n + '行');
}
