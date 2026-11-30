import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../public/upcoming-comics.json');

function toLocalIso(date) {
  // 日本時間 (UTC+9) 基準で YYYY-MM-DD を算出
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(jst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(base, days) {
  const d = new Date(base.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function decodeXml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .trim();
}

function toHalfWidth(str) {
  return str.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function normalizeExactDate(raw) {
  if (!raw) return '';
  const m = toHalfWidth(raw).match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(
    Number(m[3])
  ).padStart(2, '0')}`;
}

const COMIC_OR_NOVEL_IMPRINT_RE =
  /(コミック|コミックス|comic|comics|KC|ジャンプ|サンデー|マガジン|ガンガン|ヤング|モーニング|アフタヌーン|イブニング|バンブー|ボニータ|リュエル|ハヤコミ|花とゆめ|マーガレット|りぼん|ちゃお|別フレ|デザート|Kiss|BE・LOVE|チャンピオン|ビーム|電撃|MF文庫|スニーカー文庫|ファンタジア文庫|GA文庫|HJ文庫|ガガガ文庫|オーバーラップ|ダッシュエックス|ファミ通文庫|カドカワBOOKS|MFブックス|ヒーロー文庫|ツギクル|ラノベ|ノベル|文庫|まんがタイム|きらら|バーズ|アクション|ビッグ|フラワー|プチコミ|Cheese|Sho-Comi|ゼロサム|REX|シリウス|ドラゴン|角川|角川ビーンズ|ルビー|リブレ|ビーボーイ|ダリア|ディアプラス|花音|Qpa|フルール|ガッシュ|ルチル|ジュネット|マッグガーデン|ブレイド|アース・スター|モンスター|グラスト|アルファポリス|TOブックス|PASH|星海社|双葉社|芳文社|白泉社|一迅社|秋田書店|竹書房|スクウェア・エニックス|集英社|講談社|小学館|KADOKAWA|新潮社|日本文芸社|リイド社|徳間書店|幻冬舎|コアマガジン|宙出版|笠倉|大洋図書|フロンティアワークス|オーバーラップ|キルタイム|マイクロマガジン|ワニブックス|ジーオーティー|海王社|祥伝社|実業之日本社|ぶんか社|少年画報社|ホーム社|メディアソフト|SBクリエイティブ|ホビージャパン|宝島社)/i;

const NOISE_RE =
  /(総集編|公式ファンブック|ファンブック|キャラクターブック|公式ガイド|ガイドブック|副読本|画集|イラスト集|図録|原画集|アニメコミックス|フィルムコミック|カレンダー|ステッカー|シールブック|ぬりえ|フォトブック|photo\s*book|music\s*collection|サウンドトラック|スコア|分冊版|単話版?|合本版|全巻セット|セット買い|ベスト10|spoon\.2di|\bmagazine\b|週刊少年|月刊少年|ジャンプgiga|徹底解説|読み解く|大研究|家計簿|時刻表|六法全書)/i;

async function fetchJproRange(fromIso, untilIso) {
  const results = [];
  let startIdx = 1;
  const pageSize = 500;

  while (startIdx <= 2000) {
    const url = `https://ndlsearch.ndl.go.jp/api/opensearch?dpid=jpro-book&from=${encodeURIComponent(
      fromIso
    )}&until=${encodeURIComponent(untilIso)}&cnt=${pageSize}&idx=${startIdx}`;
    const res = await fetch(url);
    if (!res.ok) break;
    const xml = await res.text();
    const totalResults = Number(
      xml.match(/<openSearch:totalResults>(\d+)<\/openSearch:totalResults>/)?.[1] || '0'
    );

    const itemRe = /<item>([\s\S]*?)<\/item>/g;
    let m;
    let pageCount = 0;
    while ((m = itemRe.exec(xml)) !== null) {
      pageCount += 1;
      const block = m[1];
      const title = decodeXml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
      if (!title) continue;
      const vol = decodeXml(
        block.match(/<dcndl:volume>([\s\S]*?)<\/dcndl:volume>/)?.[1] || ''
      );
      if (NOISE_RE.test(toHalfWidth(`${title} ${vol}`))) continue;

      const issuedRaw = decodeXml(
        block.match(/<dcterms:issued[^>]*>([\s\S]*?)<\/dcterms:issued>/)?.[1] ||
          block.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/)?.[1] ||
          ''
      );
      const salesDate = normalizeExactDate(issuedRaw);
      if (!salesDate || salesDate < fromIso || salesDate > untilIso) continue;

      const imprint = decodeXml(
        block.match(/<dcndl:seriesTitle>([\s\S]*?)<\/dcndl:seriesTitle>/)?.[1] || ''
      );
      const publisher = decodeXml(
        block.match(/<dc:publisher>([\s\S]*?)<\/dc:publisher>/)?.[1] || ''
      );
      const authorRaw = decodeXml(
        block.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/)?.[1] ||
          block.match(/<author>([\s\S]*?)<\/author>/)?.[1] ||
          ''
      );
      const author = authorRaw
        .replace(/[,，].*$/, '')
        .replace(/\s*(?:著|作|画|原作).*$/, '')
        .trim();

      const isbn = decodeXml(
        block.match(/dcndl:ISBN13[^>]*>([\s\S]*?)<\/dc:identifier>/)?.[1] ||
          block.match(/dcndl:ISBN[^>]*>([\s\S]*?)<\/dc:identifier>/)?.[1] ||
          ''
      ).replace(/[^0-9]/g, '');

      // コミック・ラノベ関連レーベル／主要出版社のみ保持してサイズを最適化
      const normImprint = toHalfWidth(imprint);
      const normPublisher = toHalfWidth(publisher);
      if (
        !COMIC_OR_NOVEL_IMPRINT_RE.test(normImprint) &&
        !COMIC_OR_NOVEL_IMPRINT_RE.test(normPublisher)
      ) {
        continue;
      }

      results.push({
        t: title,
        v: vol || undefined,
        d: salesDate,
        i: isbn.length === 13 ? isbn : undefined,
        p: publisher || undefined,
        s: imprint || undefined,
        a: author || undefined,
      });
    }

    if (pageCount === 0 || startIdx + pageCount - 1 >= totalResults) break;
    startIdx += pageCount;
  }

  return results;
}

async function main() {
  const now = new Date();
  const startDay = -7;
  const endDay = 60;
  const sliceDays = 3;

  const ranges = [];
  for (let offset = startDay; offset <= endDay; offset += sliceDays) {
    const fromIso = toLocalIso(addDays(now, offset));
    const untilIso = toLocalIso(addDays(now, Math.min(endDay, offset + sliceDays - 1)));
    ranges.push([fromIso, untilIso]);
  }

  console.log(
    `Fetching JPRO upcoming comics for ${ranges[0][0]} .. ${ranges[ranges.length - 1][1]} (${ranges.length} slices)...`
  );

  const byKey = new Map();
  // 3並列で負荷を抑えつつ高速取得
  for (let i = 0; i < ranges.length; i += 3) {
    const batch = ranges.slice(i, i + 3);
    const batchItems = await Promise.all(
      batch.map(([f, u]) => fetchJproRange(f, u).catch(() => []))
    );
    for (const items of batchItems) {
      for (const item of items) {
        const dedupKey = item.i || `${item.d}::${item.t}`;
        if (!byKey.has(dedupKey)) {
          byKey.set(dedupKey, item);
        }
      }
    }
  }

  const items = Array.from(byKey.values()).sort(
    (a, b) => a.d.localeCompare(b.d) || a.t.localeCompare(b.t, 'ja')
  );

  const payload = {
    generated_at: new Date().toISOString(),
    from: ranges[0][0],
    until: ranges[ranges.length - 1][1],
    count: items.length,
    items,
  };

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  const jsonText = JSON.stringify(payload);
  await fs.writeFile(OUT_PATH, jsonText, 'utf8');

  const dec16Count = items.filter((x) => x.d === '2026-12-16').length;
  console.log(
    `Saved ${items.length} items (${Math.round(jsonText.length / 1024)} KB) to ${OUT_PATH}`
  );
  console.log(`2026-12-16 items: ${dec16Count}`);
  console.log(
    'Sample 12/16:',
    items
      .filter((x) => x.d === '2026-12-16')
      .slice(0, 6)
      .map((x) => `${x.t} (${x.p})`)
  );
  console.log(
    'Has ダンダダン 27:',
    items.find((x) => x.t.includes('ダンダダン'))
  );
  console.log(
    'Has カグラバチ 13:',
    items.find((x) => x.t.includes('カグラバチ'))
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
