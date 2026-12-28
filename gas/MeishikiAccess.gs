/**
 * 命式ツール（会員専用ページ /meishiki）の鍵わたし
 *
 * サイトには暗号化したツールだけを置いている（tools/meishiki-encrypt.mjs）。
 * ページを開くたびにここで会員番号・暗証番号・会員ステータスを確かめ、在籍中の会員にだけ復号の鍵を返す。
 * → 会員DBで「会員ステータス」を「退会」にすると、その人は次に開くときから使えない。
 *
 * 必要なスクリプトプロパティ：MEISHIKI_KEY（ローカルの private/meishiki-key.txt の中身。base64）
 * 鍵はこのファイルに書かない（リポジトリが PUBLIC のため）。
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

/**
 * meishiki_key
 * @param {{memberNo:string, pin:string}} data
 */
function handleMeishikiKey(data) {
  const no = String(data.memberNo || '').trim();
  let hit;
  try {
    hit = mpFindMember_(no, data.pin);
  } catch (e) {
    if (no) llRecord_(no, null, false, 'meishiki');
    throw e;
  }
  const p = hit.properties;
  if (!msCanUse_(p)) {
    llRecord_(no, hit, false, 'meishiki');
    throw new Error('命式ツールは、Fortune Labo に在籍中の会員の方がご利用いただけます。');
  }
  const key = PropertiesService.getScriptProperties().getProperty('MEISHIKI_KEY');
  if (!key) throw new Error('命式ツールの準備中です。しばらくしてからお試しください。');
  llRecord_(no, hit, true, 'meishiki');
  return jsonOutput({
    status: 'ok',
    key: key.trim(),
    name: cpText_(p['氏名']),
  });
}
