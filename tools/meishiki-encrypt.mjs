// 命式ツール（製品版）を暗号化して、会員専用ページ /meishiki 用に置く。
//
//   node tools/meishiki-encrypt.mjs            # 命式ツールを作り直したら毎回これ（鍵はそのまま）
//   node tools/meishiki-encrypt.mjs --rotate   # 鍵を作り直す（鍵が漏れたとき）。GASのスクリプトプロパティも差し替える
//
// しくみ：
// - このリポジトリは PUBLIC で、GitHub Pages には鍵をかけられない。そこで置くのは暗号文だけにする
// - 鍵はローカルの private/meishiki-key.txt（.gitignore 済み）と、GAS のスクリプトプロパティ MEISHIKI_KEY にだけ置く
// - /meishiki を開くたびに GAS が会員番号・暗証番号・会員ステータスを確かめ、在籍中の会員にだけ鍵を返す
//   → 退会にした人は、次に開くときから使えない
// - 元ファイルは クロード広場/命式ツール/dist/命式ツール.html（命式ツール側の tools/build_single.py で作る配布用の1ファイル版）
//
// 出力：public/meishiki/tool-<hash>.bin（iv 12バイト＋AES-256-GCM の暗号文。中身は gzip した HTML）
//       src/data/meishiki.json（ページが読むファイル名と作成日）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(ROOT, '../../クロード広場/命式ツール/dist/命式ツール.html');
const KEY_FILE = path.join(ROOT, 'private', 'meishiki-key.txt');
const OUT_DIR = path.join(ROOT, 'public', 'meishiki');
const META = path.join(ROOT, 'src', 'data', 'meishiki.json');

if (!fs.existsSync(SRC)) {
  console.error('命式ツールの1ファイル版が見つかりません: ' + SRC);
  console.error('先に 命式ツール/tools/build_single.py を実行してください。');
  process.exit(1);
}

// 鍵（32バイト、base64）。無ければ作る。--rotate で作り直す
const rotate = process.argv.includes('--rotate');
let key;
if (!rotate && fs.existsSync(KEY_FILE)) {
  key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error('private/meishiki-key.txt の鍵が壊れています（32バイトではない）');
} else {
  key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, key.toString('base64') + '\n');
  console.log('鍵を新しく作りました → ' + KEY_FILE);
  console.log('★ GAS のスクリプトプロパティ MEISHIKI_KEY に、このファイルの中身を貼ってください（貼るまでは開けません）');
}

// FL向けの手直し（元ファイルは直さない）
// - 手相タブを外す（2026-12-29 本人依頼）。体験版と同じやり方で SYS_TEXT から tesou を消す
const FL_EDITS = [
  ['if (DEMO) delete SYS_TEXT.tesou;', 'delete SYS_TEXT.tesou;   // Fortune Labo 版は手相タブを出さない'],
  // - 基本情報は会員ごとにクラウド（GASのドライブ）へ保存するので、説明文を合わせる（2026-12-29）
  ['入力した生年月日や名前はどこにも送信されません。「基本情報を保存」を押したときだけ、このブラウザの中に保存します。',
   '入力した生年月日や名前はどこにも送信されません。「基本情報を保存」を押したときだけ、Fortune Labo の会員ごとの保存場所に送って保存します。'],
  ['入力内容はどこにも送信されません（「基本情報を保存」を押したときだけ、このブラウザに保存します）。',
   '入力内容はどこにも送信されません（「基本情報を保存」を押したときだけ、Fortune Labo の会員ごとの保存場所に保存します）。'],
  ['このブラウザの中だけに保存しています（ほかの端末やブラウザには出ません）。ブラウザのデータを消すと消えます。',
   'Fortune Labo の会員ごとに保存しています。同じ会員番号でひらけば、ほかの端末からも読み込めます。'],
];
let text = fs.readFileSync(SRC, 'utf8');
for (const [a, b] of FL_EDITS) {
  if (text.split(a).length !== 2) {
    console.error('命式ツールの中身が変わったため、手直しの場所が見つかりません: ' + a);
    process.exit(1);
  }
  text = text.replace(a, b);
}
const html = Buffer.from(text, 'utf8');
const gz = zlib.gzipSync(html, { level: 9 });
const iv = crypto.randomBytes(12);
const c = crypto.createCipheriv('aes-256-gcm', key, iv);
const ct = Buffer.concat([c.update(gz), c.final(), c.getAuthTag()]);   // WebCrypto は「暗号文＋タグ」の順で受け取る
const bin = Buffer.concat([iv, ct]);
const hash = crypto.createHash('sha256').update(bin).digest('hex').slice(0, 10);
const name = `tool-${hash}.bin`;

// 古い暗号文を消して入れ替える
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const f of fs.readdirSync(OUT_DIR)) if (/^tool-.*\.bin$/.test(f)) fs.unlinkSync(path.join(OUT_DIR, f));
fs.writeFileSync(path.join(OUT_DIR, name), bin);

const srcDate = fs.statSync(SRC).mtime;
fs.writeFileSync(META, JSON.stringify({
  file: `meishiki/${name}`,
  source: path.basename(SRC),
  sourceUpdated: srcDate.toISOString(),
  bytes: bin.length,
}, null, 2) + '\n');

console.log(`元: ${(html.length / 1e6).toFixed(1)}MB → 暗号文: ${(bin.length / 1e6).toFixed(1)}MB  public/meishiki/${name}`);
console.log('元ファイルの更新日: ' + srcDate.toLocaleString('ja-JP'));
