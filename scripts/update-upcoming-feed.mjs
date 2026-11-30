import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../public/upcoming-comics.json');

const FETCH_HEADERS = {
  'User-Agent': 'MofuShelf-FeedBot/1.0 (+https://legolanndo.github.io/mofushelf/)',
  Accept: 'text/html,application/xml,application/xhtml+xml,*/*',
};

function getJstNow() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

function toJstIso(date) {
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

function getMonthPairJst() {
  const jst = getJstNow();
  const y1 = jst.getUTCFullYear();
  const m1 = jst.getUTCMonth() + 1;
  const nextDate = new Date(Date.UTC(y1, m1, 1)); // month is 0-based so m1 is next month
  const y2 = nextDate.getUTCFullYear();
  const m2 = nextDate.getUTCMonth() + 1;
  return [
    { y: y1, m: m1, ym: `${y1}${String(m1).padStart(2, '0')}` },
    { y: y2, m: m2, ym: `${y2}${String(m2).padStart(2, '0')}` },
  ];
}

function decodeHtml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toHalfWidth(str) {
  return str.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function normalizeTitleKey(str) {
  return toHalfWidth(str)
    .toLowerCase()
    .replace(/[\s・:：!！?？\-―~～〜()（）【】「」『』.,、。'’"”★☆♪♡]/g, '');
}

function normalizeExactDate(raw) {
  if (!raw) return '';
  const m = toHalfWidth(raw).match(
    /(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})/
  );
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const COMIC_OR_NOVEL_IMPRINT_RE =
  /(コミック|コミックス|comic|comics|KC|ジャンプ|サンデー|マガジン|ガンガン|ヤング|モーニング|アフタヌーン|イブニング|バンブー|ボニータ|リュエル|ハヤコミ|花とゆめ|マーガレット|りぼん|ちゃお|別フレ|デザート|Kiss|BE・LOVE|チャンピオン|ビーム|電撃|MF文庫|スニーカー文庫|ファンタジア文庫|GA文庫|HJ文庫|ガガガ文庫|オーバーラップ|ダッシュエックス|ファミ通文庫|カドカワBOOKS|MFブックス|ヒーロー文庫|ツギクル|ラノベ|ノベル|文庫|まんがタイム|きらら|バーズ|アクション|ビッグ|フラワー|プチコミ|Cheese|Sho-Comi|ゼロサム|REX|シリウス|ドラゴン|角川|角川ビーンズ|ルビー|リブレ|ビーボーイ|ダリア|ディアプラス|花音|Qpa|フルール|ガッシュ|ルチル|ジュネット|マッグガーデン|ブレイド|アース・スター|モンスター|グラスト|アルファポリス|TOブックス|PASH|星海社|双葉社|芳文社|白泉社|一迅社|秋田書店|竹書房|スクウェア・エニックス|集英社|講談社|小学館|KADOKAWA|新潮社|日本文芸社|リイド社|徳間書店|幻冬舎|コアマガジン|宙出版|笠倉|大洋図書|フロンティアワークス|キルタイム|マイクロマガジン|ワニブックス|ジーオーティー|海王社|祥伝社|実業之日本社|ぶんか社|少年画報社|ホーム社|メディアソフト|SBクリエイティブ|ホビージャパン|宝島社)/i;

const NOISE_RE =
  /(総集編|公式ファンブック|ファンブック|キャラクターブック|公式ガイド|ガイドブック|副読本|画集|イラスト集|図録|原画集|アニメコミックス|フィルムコミック|カレンダー|ステッカー|シールブック|ぬりえ|フォトブック|photo\s*book|写真集|music\s*collection|サウンドトラック|スコア|分冊版|単話版?|合本版|全巻セット|セット買い|ベスト10|spoon\.2di|\bmagazine\b|週刊少年|月刊少年|ジャンプgiga|徹底解説|読み解く|大研究|家計簿|時刻表|六法全書)/i;

// 1. 講談社公式コミック発売予定表（紙版）
async function fetchKodanshaOfficial(months) {
  const items = [];
  for (const { ym } of months) {
    try {
      const res = await fetch(`https://www.kodansha.co.jp/comic/calendar/${ym}`, {
        headers: FETCH_HEADERS,
      });
      if (!res.ok) continue;
      const html = await res.text();
      const cardRe =
        /<a[^>]+href="https:\/\/www\.kodansha\.co\.jp\/comic\/products\/[^"]+"[^>]*>([\s\S]*?)<\/a>/g;
      let m;
      while ((m = cardRe.exec(html)) !== null) {
        const block = m[1];
        const ps = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((pm) =>
          decodeHtml(pm[1])
        );
        if (ps.length < 2) continue;
        const salesDate = normalizeExactDate(ps[0]);
        const title = ps[1];
        if (!salesDate || !title || NOISE_RE.test(toHalfWidth(title))) continue;
        const authorLine = ps.find((p) => /^(?:著|原作|漫画|作)[：:]/.test(p)) || '';
        const author = authorLine
          .replace(/^(?:著|原作|漫画|作)[：:]\s*/, '')
          .replace(/[\s　]+/g, ' ')
          .trim();

        items.push({
          t: title,
          d: salesDate,
          p: '講談社',
          s: '講談社コミックス',
          a: author || undefined,
        });
      }
    } catch {
      // ignore fetch error
    }
  }
  return items;
}

// 2. KADOKAWA公式 新刊カレンダー（コミック largeGenre=13 & ライトノベル largeGenre=12）
async function fetchKadokawaOfficial() {
  const items = [];
  const targets = [
    { genre: 13, imprint: 'KADOKAWAコミックス', target: '' },
    { genre: 13, imprint: 'KADOKAWAコミックス', target: '2' },
    { genre: 12, imprint: 'KADOKAWAライトノベル', target: '' },
    { genre: 12, imprint: 'KADOKAWAライトノベル', target: '2' },
  ];

  for (const cfg of targets) {
    try {
      const qs = cfg.target
        ? `target=${cfg.target}&largeGenre=${cfg.genre}`
        : `largeGenre=${cfg.genre}`;
      const res = await fetch(`https://www.kadokawa.co.jp/calendar/?${qs}`, {
        headers: FETCH_HEADERS,
      });
      if (!res.ok) continue;
      const html = await res.text();
      const ymMatch = html.match(/<title>[^<]*?(\d{4})年(\d{1,2})月発売/);
      if (!ymMatch) continue;
      const year = Number(ymMatch[1]);
      const month = Number(ymMatch[2]);

      // <div id="date-16" class="calendar-main date-16"> ごとに分割
      const daySplits = html.split(/<div\s+id="date-(\d{1,2})"\s+class="calendar-main/g);
      for (let i = 1; i < daySplits.length; i += 2) {
        const day = Number(daySplits[i]);
        const section = daySplits[i + 1] || '';
        if (day < 1 || day > 31) continue;
        const salesDate = `${year}-${String(month).padStart(2, '0')}-${String(
          day
        ).padStart(2, '0')}`;

        const bookRe = /<div class="calendar-book-face">([\s\S]*?)<\/div>/g;
        let bm;
        while ((bm = bookRe.exec(section)) !== null) {
          const face = bm[1];
          const alt = decodeHtml(face.match(/alt="([^"]+)"/)?.[1] || '');
          if (!alt || NOISE_RE.test(toHalfWidth(alt))) continue;
          const isbn = face.match(/(9784\d{9})/)?.[1] || undefined;
          items.push({
            t: alt,
            d: salesDate,
            i: isbn,
            p: 'KADOKAWA',
            s: cfg.imprint,
          });
        }
      }
    } catch {
      // ignore
    }
  }
  return items;
}

// 3. 小学館公式 コミックス発売予定
async function fetchShogakukanOfficial() {
  const items = [];
  try {
    const res = await fetch('https://shogakukan-comic.jp/', {
      headers: FETCH_HEADERS,
    });
    if (!res.ok) return items;
    const html = await res.text();
    const secStart = html.indexOf('コミックス発売予定');
    if (secStart < 0) return items;
    const secEnd = html.indexOf('</section>', secStart);
    const section = html.slice(secStart, secEnd > secStart ? secEnd : secStart + 120000);

    const dayParts = section.split(/<h3>\s*(\d{4}\/\d{1,2}\/\d{1,2})\s*<\/h3>/g);
    for (let i = 1; i < dayParts.length; i += 2) {
      const salesDate = normalizeExactDate(dayParts[i]);
      const block = dayParts[i + 1] || '';
      if (!salesDate) continue;

      const dtRe =
        /<dt>\s*<a[^>]+href="[^"]*isbn=(\d{13})[^"]*"[^>]*>([\s\S]*?)<span>([\s\S]*?)<\/span>\s*<\/a>\s*<\/dt>(?:\s*<dd>([\s\S]*?)<\/dd>)?/g;
      let dm;
      while ((dm = dtRe.exec(block)) !== null) {
        const isbn = dm[1];
        const imprint = decodeHtml(dm[2]);
        const title = decodeHtml(dm[3]);
        const dd = dm[4] ? decodeHtml(dm[4]) : '';
        if (!title || NOISE_RE.test(toHalfWidth(title))) continue;
        const author = dd
          .replace(/^(?:著|原作|作画|作)[：:]\s*/, '')
          .replace(/\s*(?:作画|キャラクター原案|訳|監修)[：:].*$/, '')
          .trim();

        items.push({
          t: title,
          d: salesDate,
          i: isbn,
          p: '小学館',
          s: imprint || '小学館コミックス',
          a: author || undefined,
        });
      }
    }
  } catch {
    // ignore
  }
  return items;
}

// 4. スクウェア・エニックス公式 発売予定情報
async function fetchSquareEnixOfficial() {
  const items = [];
  try {
    const res = await fetch('https://magazine.jp.square-enix.com/top/calendar/', {
      headers: FETCH_HEADERS,
    });
    if (!res.ok) return items;
    const html = await res.text();
    const liRe =
      /<li>\s*<span class="dates">([\s\S]*?)<\/span>\s*<div class="cont[^"]*">([\s\S]*?)<\/div>\s*<\/li>/g;
    let m;
    while ((m = liRe.exec(html)) !== null) {
      const salesDate = normalizeExactDate(decodeHtml(m[1]));
      const cont = m[2];
      if (!salesDate) continue;
      const imprint = decodeHtml(
        cont.match(/<span class="tit01[^"]*">([\s\S]*?)<\/span>/)?.[1] || ''
      );
      const title = decodeHtml(
        cont.match(/<p class="tit02[^"]*">([\s\S]*?)<\/p>/)?.[1] || ''
      );
      if (!title || NOISE_RE.test(toHalfWidth(title))) continue;
      const more = decodeHtml(
        cont.match(/<div class="moreTxt">([\s\S]*?)<\/div>/)?.[1] || ''
      );
      const author = more
        .replace(/^(?:原作|著|漫画|作画)[：:]\s*/, '')
        .replace(/\s*(?:漫画|作画|キャラクター原案)[：:].*$/, '')
        .trim();

      items.push({
        t: title,
        d: salesDate,
        p: 'スクウェア・エニックス',
        s: `${imprint} コミックス`.trim(),
        a: author || undefined,
      });
    }
  } catch {
    // ignore
  }
  return items;
}

// 5. 白泉社公式 新刊情報
async function fetchHakusenshaOfficial(months) {
  const items = [];
  for (const { y, m } of months) {
    try {
      const mm = String(m).padStart(2, '0');
      const res = await fetch(
        `https://www.hakusensha.co.jp/shinkan/?shinkan_year=${y}&shinkan_month=${mm}`,
        { headers: FETCH_HEADERS }
      );
      if (!res.ok) continue;
      const html = await res.text();
      const trRe = /<tr>([\s\S]*?)<\/tr>/g;
      let tr;
      while ((tr = trRe.exec(html)) !== null) {
        const row = tr[1];
        const dateRaw = decodeHtml(
          row.match(/<td[^>]*releaseDate[^>]*>([\s\S]*?)<\/td>/)?.[1] || ''
        );
        const salesDate = normalizeExactDate(dateRaw);
        if (!salesDate) continue;
        const title = decodeHtml(
          row.match(/<a[^>]+href="[^"]*comicslist\/\d+\/"[^>]*>([\s\S]*?)<\/a>/)?.[1] ||
            ''
        );
        if (!title || NOISE_RE.test(toHalfWidth(title))) continue;
        const author = decodeHtml(
          row.match(/<a[^>]+_searchtype=authors[^>]*>([\s\S]*?)<\/a>/)?.[1] || ''
        );
        items.push({
          t: title,
          d: salesDate,
          p: '白泉社',
          s: '白泉社コミックス',
          a: author || undefined,
        });
      }
    } catch {
      // ignore
    }
  }
  return items;
}

// 6. 国立国会図書館サーチ（JPRO 出版予定：集英社・秋田書店・竹書房・双葉社・芳文社・一迅社など全社横断）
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
      xml.match(/<openSearch:totalResults>(\d+)<\/openSearch:totalResults>/)?.[1] ||
        '0'
    );

    const itemRe = /<item>([\s\S]*?)<\/item>/g;
    let m;
    let pageCount = 0;
    while ((m = itemRe.exec(xml)) !== null) {
      pageCount += 1;
      const block = m[1];
      const title = decodeHtml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
      if (!title) continue;
      const vol = decodeHtml(
        block.match(/<dcndl:volume>([\s\S]*?)<\/dcndl:volume>/)?.[1] || ''
      );
      if (NOISE_RE.test(toHalfWidth(`${title} ${vol}`))) continue;

      const issuedRaw = decodeHtml(
        block.match(/<dcterms:issued[^>]*>([\s\S]*?)<\/dcterms:issued>/)?.[1] ||
          block.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/)?.[1] ||
          ''
      );
      const salesDate = normalizeExactDate(issuedRaw);
      if (!salesDate || salesDate < fromIso || salesDate > untilIso) continue;

      const imprint = decodeHtml(
        block.match(/<dcndl:seriesTitle>([\s\S]*?)<\/dcndl:seriesTitle>/)?.[1] || ''
      );
      const publisher = decodeHtml(
        block.match(/<dc:publisher>([\s\S]*?)<\/dc:publisher>/)?.[1] || ''
      );
      const authorRaw = decodeHtml(
        block.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/)?.[1] ||
          block.match(/<author>([\s\S]*?)<\/author>/)?.[1] ||
          ''
      );
      const author = authorRaw
        .replace(/[,，].*$/, '')
        .replace(/\s*(?:著|作|画|原作).*$/, '')
        .trim();

      const isbn = decodeHtml(
        block.match(/dcndl:ISBN13[^>]*>([\s\S]*?)<\/dc:identifier>/)?.[1] ||
          block.match(/dcndl:ISBN[^>]*>([\s\S]*?)<\/dc:identifier>/)?.[1] ||
          ''
      ).replace(/[^0-9]/g, '');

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
  const months = getMonthPairJst();
  const minDateIso = toJstIso(addDays(now, -7));
  const maxDateIso = toJstIso(addDays(now, 65));

  console.log(
    `Collecting upcoming comics (${minDateIso} .. ${maxDateIso}) from official publishers + NDL/JPRO...`
  );

  // 1) 主要5出版社の公式発売予定を並列取得
  const [kodanshaItems, kadokawaItems, shogakukanItems, sqexItems, hakusenshaItems] =
    await Promise.all([
      fetchKodanshaOfficial(months),
      fetchKadokawaOfficial(),
      fetchShogakukanOfficial(),
      fetchSquareEnixOfficial(),
      fetchHakusenshaOfficial(months),
    ]);

  console.log(
    `Official feeds -> Kodansha: ${kodanshaItems.length}, KADOKAWA: ${kadokawaItems.length}, Shogakukan: ${shogakukanItems.length}, SqEx: ${sqexItems.length}, Hakusensha: ${hakusenshaItems.length}`
  );

  // 2) NDL / JPRO（集英社・秋田書店・竹書房・双葉社・芳文社・一迅社など全出版社横断）
  const ranges = [];
  for (let offset = -7; offset <= 60; offset += 3) {
    const fromIso = toJstIso(addDays(now, offset));
    const untilIso = toJstIso(addDays(now, Math.min(60, offset + 2)));
    ranges.push([fromIso, untilIso]);
  }

  const jproItems = [];
  for (let i = 0; i < ranges.length; i += 3) {
    const batch = ranges.slice(i, i + 3);
    const batchRes = await Promise.all(
      batch.map(([f, u]) => fetchJproRange(f, u).catch(() => []))
    );
    batchRes.forEach((arr) => jproItems.push(...arr));
  }
  console.log(`NDL/JPRO items -> ${jproItems.length}`);

  // 3) ISBN & 日付+正規化タイトルで重複統合（公式＋JPROのメタ情報を補完し合う）
  const merged = [];
  const byIsbn = new Map();
  const byDateTitle = new Map();

  const upsert = (raw) => {
    if (!raw.d || raw.d < minDateIso || raw.d > maxDateIso) return;
    const normTitle = normalizeTitleKey(`${raw.t}${raw.v ? raw.v : ''}`);
    if (!normTitle) return;
    const dtKey = `${raw.d}::${normTitle}`;

    const existing =
      (raw.i ? byIsbn.get(raw.i) : undefined) || byDateTitle.get(dtKey);
    if (!existing) {
      const clean = {
        t: raw.t,
        ...(raw.v ? { v: raw.v } : {}),
        d: raw.d,
        ...(raw.i ? { i: raw.i } : {}),
        ...(raw.p ? { p: raw.p } : {}),
        ...(raw.s ? { s: raw.s } : {}),
        ...(raw.a ? { a: raw.a } : {}),
      };
      merged.push(clean);
      if (clean.i) byIsbn.set(clean.i, clean);
      byDateTitle.set(dtKey, clean);
    } else {
      if (!existing.i && raw.i) {
        existing.i = raw.i;
        byIsbn.set(raw.i, existing);
      }
      if (!existing.a && raw.a) existing.a = raw.a;
      if (!existing.p && raw.p) existing.p = raw.p;
      if (!existing.s && raw.s) existing.s = raw.s;
    }
  };

  // 公式データを先に入れ、JPROでISBNや他出版社を補完
  [
    ...kodanshaItems,
    ...kadokawaItems,
    ...shogakukanItems,
    ...sqexItems,
    ...hakusenshaItems,
    ...jproItems,
  ].forEach(upsert);

  merged.sort((a, b) => a.d.localeCompare(b.d) || a.t.localeCompare(b.t, 'ja'));

  const payload = {
    generated_at: new Date().toISOString(),
    from: minDateIso,
    until: maxDateIso,
    count: merged.length,
    items: merged,
  };

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  const jsonText = JSON.stringify(payload);
  await fs.writeFile(OUT_PATH, jsonText, 'utf8');

  const dec16 = merged.filter((x) => x.d === '2026-12-16');
  const dec16Kodansha = dec16.filter((x) => (x.p || '').includes('講談社'));
  console.log(
    `Saved ${merged.length} items (${Math.round(jsonText.length / 1024)} KB) to ${OUT_PATH}`
  );
  console.log(`2026-12-16 total: ${dec16.length} (Kodansha: ${dec16Kodansha.length})`);
  console.log(
    '2026-12-16 Kodansha sample:',
    dec16Kodansha.slice(0, 15).map((x) => x.t)
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
