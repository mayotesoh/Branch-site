/**
 * 命式ツール（会員専用ページ /meishiki）の鍵わたし
 *
 * サイトには暗号化したツールだけを置いている（tools/meishiki-encrypt.mjs）。
 * ページを開くたびにここで会員番号・暗証番号・会員ステータスを確かめ、在籍中の会員にだけ復号の鍵を返す。
 * → 会員DBで「会員ステータス」を「退会」にすると、その人は次に開くときから使えない。
 *
 * 必要なスクリプトプロパティ：MEISHIKI_KEY（ローカルの private/meishiki-key.txt の中身。base64）
 * 鍵はこのファイルに書かない（リポジトリが PUBLIC のため）。
 *
 * 基本情報の保存（2026-12-29 本人依頼：会員ごとに保存して、どの端末からも読み込めるように）
 * - ツールが保存する「基本情報」（お客様の名前・生年月日など。localStorage の meishiki.profiles）を、
 *   会員ごとに GAS の持ち主のドライブへ JSON ファイルで置く（フォルダ「Fortune Labo 命式ツール 保存データ」、ファイル名＝会員番号.json）
 * - 鍵わたし（meishiki_key）のときに一緒に返し、保存・削除のたびに meishiki_profiles_save で受け取る
 * - フォルダIDはスクリプトプロパティ MEISHIKI_DATA_FOLDER（無ければ初回に作る）
 */

// 使える会員ステータス（2026-12-28 本人決定：活動中・要フォロー・退会検討。退会・見込みは不可）
const MS_ALLOWED_STATUS = ['活動中', '要フォロー', '退会検討'];
// ステータスが空欄でも使える区分（運営はステータス未入力のため）
const MS_STAFF_KUBUN = ['運営', '講師'];

function msCanUse_(p) {
  const status = p['会員ステータス'] && p['会員ステータス'].select ? p['会員ステータス'].select.name : '';
  const kubun = p['区分'] && p['区分'].select ? p['区分'].select.name : '';
  if (MS_ALLOWED_STATUS.indexOf(status) >= 0) return true;
  if (!status && MS_STAFF_KUBUN.indexOf(kubun) >= 0) return true;
  return false;
}

/** 会員番号・暗証番号・在籍を確かめて、会員の Notion ページを返す */
function msAuth_(data) {
  const no = String(data.memberNo || '').trim();
  let hit;
  try {
    hit = mpFindMember_(no, data.pin);
  } catch (e) {
    if (no) llRecord_(no, null, false, 'meishiki');
    throw e;
  }
  if (!msCanUse_(hit.properties)) {
    llRecord_(no, hit, false, 'meishiki');
    throw new Error('命式ツールは、Fortune Labo に在籍中の会員の方がご利用いただけます。');
  }
  return hit;
}

// ---- 基本情報の保存先（ドライブ） ----
const MS_FOLDER_NAME = 'Fortune Labo 命式ツール 保存データ';
const MS_MAX_PROFILES = 300;      // ツール側の上限と同じ
const MS_MAX_BYTES = 2000000;     // 念のための上限（1人 約2MB）

function msFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('MEISHIKI_DATA_FOLDER');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* 消されていたら作り直す */ }
  }
  const f = DriveApp.createFolder(MS_FOLDER_NAME);
  props.setProperty('MEISHIKI_DATA_FOLDER', f.getId());
  return f;
}

function msFileName_(hit) {
  const no = cpText_(hit.properties['会員番号']).trim().replace(/[^0-9A-Za-z_-]/g, '_');
  return (no || hit.id) + '.json';
}

/** 保存データ { profiles:[...], updatedAt:number } を読む（無ければ null） */
function msReadData_(hit) {
  const it = msFolder_().getFilesByName(msFileName_(hit));
  if (!it.hasNext()) return null;
  try {
    const d = JSON.parse(it.next().getBlob().getDataAsString('UTF-8'));
    return { profiles: Array.isArray(d.profiles) ? d.profiles : [], updatedAt: Number(d.updatedAt) || 0 };
  } catch (e) {
    return null;
  }
}

function msWriteData_(hit, profiles) {
  const now = Date.now();
  const body = JSON.stringify({ memberNo: cpText_(hit.properties['会員番号']), profiles: profiles, updatedAt: now });
  const folder = msFolder_();
  const it = folder.getFilesByName(msFileName_(hit));
  if (it.hasNext()) it.next().setContent(body);
  else folder.createFile(msFileName_(hit), body, 'application/json');
  return now;
}

/** 名前で重ねる。同じ名前は保存日時の新しいほう。新しい順に並べる */
function msMerge_(a, b) {
  const by = {};
  a.concat(b).forEach(function (p) {
    if (!p || typeof p.name !== 'string') return;
    const cur = by[p.name];
    if (!cur || (Number(p.saved) || 0) > (Number(cur.saved) || 0)) by[p.name] = p;
  });
  return Object.keys(by).map(function (k) { return by[k]; })
    .sort(function (x, y) { return (Number(y.saved) || 0) - (Number(x.saved) || 0); })
    .slice(0, MS_MAX_PROFILES);
}

/**
 * meishiki_profiles_save
 * @param {{memberNo:string, pin:string, profiles:Array, baseAt:number}} data
 * baseAt＝その端末が最後に受け取った updatedAt。それより後にほかの端末が保存していたら、上書きせずに重ねる
 */
function handleMeishikiProfilesSave(data) {
  const hit = msAuth_(data);
  if (!Array.isArray(data.profiles)) throw new Error('保存する内容が正しくありません。');
  let profiles = data.profiles.filter(function (p) { return p && typeof p.name === 'string' && p.A; }).slice(0, MS_MAX_PROFILES);
  if (JSON.stringify(profiles).length > MS_MAX_BYTES) throw new Error('保存する量が多すぎます。');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cur = msReadData_(hit);
    let merged = false;
    if (cur && cur.updatedAt > (Number(data.baseAt) || 0)) {
      profiles = msMerge_(cur.profiles, profiles);
      merged = true;
    }
    const at = msWriteData_(hit, profiles);
    return jsonOutput({ status: 'ok', updatedAt: at, merged: merged, profiles: merged ? profiles : undefined });
  } finally {
    lock.releaseLock();
  }
}

/**
 * meishiki_key
 * @param {{memberNo:string, pin:string}} data
 */
function handleMeishikiKey(data) {
  const no = String(data.memberNo || '').trim();
  const hit = msAuth_(data);
  const p = hit.properties;
  const key = PropertiesService.getScriptProperties().getProperty('MEISHIKI_KEY');
  if (!key) throw new Error('命式ツールの準備中です。しばらくしてからお試しください。');
  llRecord_(no, hit, true, 'meishiki');
  // 保存した基本情報（読めなくてもツールは開けるようにする）
  let saved = null;
  try { saved = msReadData_(hit); } catch (e) { console.warn('基本情報の読み込みに失敗: ' + e); }
  return jsonOutput({
    status: 'ok',
    key: key.trim(),
    name: cpText_(p['氏名']),
    memberNo: cpText_(p['会員番号']),
    profiles: saved ? saved.profiles : null,
    profilesAt: saved ? saved.updatedAt : 0,
  });
}

/** 【初回のみ・エディタから実行】保存フォルダを作り、ドライブの許可を確かめる */
function setupMeishikiStore() {
  const f = msFolder_();
  console.log('保存フォルダ: ' + f.getName() + ' ' + f.getUrl());
}
