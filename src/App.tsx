import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  CalendarHeart,
  Lock,
  Plus,
  Settings,
  Sparkles,
} from 'lucide-react';
import { BookshelfView } from './components/BookshelfView';
import { ConfettiEffect } from './components/ConfettiEffect';
import { ScanAndAddView, ScanSubTab } from './components/ScanAndAddView';
import { SettingsView } from './components/SettingsView';
import { ShoppingAndNewView } from './components/ShoppingAndNewView';
import {
  CATALOG_SERIES,
  INITIAL_BOOKS,
  INITIAL_SERIES,
  buildIsbn,
} from './data/mockData';
import {
  ActiveTab,
  AppSettings,
  Book,
  BookTag,
  CatalogSeries,
  MangaMediaType,
  Series,
  SeriesStatus,
} from './types/manga';
import { generatePastelCover } from './utils/coverGenerator';
import { getSeriesSummary, getTodayIso } from './utils/mangaHelpers';
import {
  FetchedCatalogSeries,
  OPENBD_REAL_SERIES_PRESETS,
  OpenBdVolumeMeta,
  areSeriesSameWork,
  detectMediaType,
  fetchUpcomingReleasesForSeries,
  findMatchingExistingSeries,
  formatSeriesTitleWithMedia,
  normalizeSeriesTitle,
  parseMangaTitleAndVolume,
  stripParallelTitle,
} from './services/bookApi';
import {
  getPhoneNotificationStatus,
  sendLocalPushNotification,
} from './services/notificationService';
import {
  loadShelfFromIndexedDb,
  saveShelfToIndexedDb,
} from './services/storageService';

const STORAGE_KEYS = {
  SERIES: 'mofushelf_series_v2',
  BOOKS: 'mofushelf_books_v2',
  SETTINGS: 'mofushelf_settings_v1',
  CLEAN_INIT_V2: 'mofushelf_clean_init_v2',
  LAST_PUSH_DATE: 'mofushelf_last_push_date_v1',
};

const DEFAULT_SETTINGS: AppSettings = {
  geminiApiKey: '',
  rakutenAppId: '',
  discordWebhookUrl: '',
  browserPushEnabled: true,
  releaseNotifyDaysAhead: 3,
  supabaseUrl: '',
  supabaseAnonKey: '',
  passcodeEnabled: false,
  passcode: '1234',
};

function ensureCleanShelfV2(): void {
  if (typeof window === 'undefined') return;
  try {
    if (localStorage.getItem(STORAGE_KEYS.CLEAN_INIT_V2)) return;
    localStorage.removeItem('mofushelf_series_v1');
    localStorage.removeItem('mofushelf_books_v1');
    localStorage.setItem(STORAGE_KEYS.SERIES, '[]');
    localStorage.setItem(STORAGE_KEYS.BOOKS, '[]');
    localStorage.setItem(STORAGE_KEYS.CLEAN_INIT_V2, 'true');
    void saveShelfToIndexedDb([], []);
  } catch {
    // ストレージ制限環境では無視
  }
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function App() {
  ensureCleanShelfV2();

  const [seriesList, setSeriesList] = useState<Series[]>(() =>
    loadJson(STORAGE_KEYS.SERIES, INITIAL_SERIES)
  );
  const [books, setBooks] = useState<Book[]>(() =>
    loadJson(STORAGE_KEYS.BOOKS, INITIAL_BOOKS)
  );
  const [settings, setSettings] = useState<AppSettings>(() =>
    loadJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS)
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>('bookshelf');
  const [dropletAnimKey, setDropletAnimKey] = useState(0);
  const [scanInitialTab, setScanInitialTab] = useState<ScanSubTab>('bulk_search');

  const switchTab = (tab: ActiveTab, scanSub?: ScanSubTab) => {
    if (scanSub) {
      setScanInitialTab(scanSub);
    }
    if (tab !== activeTab) {
      setDropletAnimKey((k) => k + 1);
      setActiveTab(tab);
    }
  };
  const [confettiKey, setConfettiKey] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState<boolean>(() => settings.passcodeEnabled);
  const [passcodeInput, setPasscodeInput] = useState('');

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.SERIES, JSON.stringify(seriesList));
    localStorage.setItem(STORAGE_KEYS.BOOKS, JSON.stringify(books));
    void saveShelfToIndexedDb(seriesList, books);
  }, [seriesList, books]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  }, [settings]);

  // 初回ロード時：localStorageが空ならIndexedDBから復元し、並列英語タイトル(=)や単巻枠も自動補正
  useEffect(() => {
    const hydrateAndMigrate = async () => {
      let currentSeries = seriesList;
      let currentBooks = books;

      if (!localStorage.getItem(STORAGE_KEYS.SERIES)) {
        const idbData = await loadShelfFromIndexedDb();
        if (idbData && idbData.series.length > 0) {
          currentSeries = idbData.series;
          currentBooks = idbData.books;
        }
      }

      let seriesChanged = false;
      const expandedSeries: {
        seriesId: string;
        cleanTitle: string;
        total: number;
        author: string;
        accent: string;
        presetIsbns?: string[];
      }[] = [];

      const nextSeries = currentSeries.map((s) => {
        const cleanTitle =
          stripParallelTitle(parseMangaTitleAndVolume(s.title).seriesTitle) ||
          stripParallelTitle(s.title);
        const normClean = normalizeSeriesTitle(cleanTitle);

        const matchedPreset = OPENBD_REAL_SERIES_PRESETS.find((p) => {
          const normP = normalizeSeriesTitle(p.label);
          return normClean.includes(normP) || normP.includes(normClean);
        });
        const matchedCatalog = CATALOG_SERIES.find((c) => {
          const normC = normalizeSeriesTitle(c.title);
          return normClean.includes(normC) || normC.includes(normClean);
        });

        const finalTitle =
          matchedPreset?.label || matchedCatalog?.title || cleanTitle;
        const knownTotal = Math.max(
          s.total_published,
          matchedPreset?.isbns.length || 0,
          matchedCatalog?.total_published || 0
        );

        if (finalTitle !== s.title || knownTotal > s.total_published) {
          seriesChanged = true;
          expandedSeries.push({
            seriesId: s.id,
            cleanTitle: finalTitle,
            total: knownTotal,
            author: s.author,
            accent: s.accent_color || '#7AD9C5',
            presetIsbns: matchedPreset?.isbns,
          });
          return {
            ...s,
            title: finalTitle,
            total_published: knownTotal,
          };
        }
        return s;
      });

      const dedupedSeries: Series[] = [];
      const mergeIdMap = new Map<string, string>();
      nextSeries.forEach((s) => {
        const detectedMedia: MangaMediaType =
          s.media_type ||
          detectMediaType({ rawTitle: s.title, publisher: s.publisher });
        const normalizedSeries: Series = {
          ...s,
          media_type: detectedMedia,
          title: formatSeriesTitleWithMedia(s.title, detectedMedia),
        };
        if (
          normalizedSeries.media_type !== s.media_type ||
          normalizedSeries.title !== s.title
        ) {
          seriesChanged = true;
        }
        const keeper = dedupedSeries.find((k) =>
          areSeriesSameWork(
            {
              title: k.title,
              mediaType: k.media_type || 'comic',
              publisher: k.publisher,
            },
            {
              title: normalizedSeries.title,
              mediaType: normalizedSeries.media_type || 'comic',
              publisher: normalizedSeries.publisher,
            }
          )
        );
        if (!keeper) {
          dedupedSeries.push(normalizedSeries);
        } else {
          seriesChanged = true;
          mergeIdMap.set(normalizedSeries.id, keeper.id);
          keeper.total_published = Math.max(
            keeper.total_published,
            normalizedSeries.total_published
          );
          keeper.is_pinned = Boolean(
            keeper.is_pinned || normalizedSeries.is_pinned
          );
          if (
            (keeper.author === '著者情報なし' || keeper.author === '著者不明') &&
            normalizedSeries.author
          ) {
            keeper.author = normalizedSeries.author;
          }
        }
      });

      if (mergeIdMap.size > 0) {
        expandedSeries.forEach((info) => {
          const mapped = mergeIdMap.get(info.seriesId);
          if (mapped) info.seriesId = mapped;
        });
      }

      let booksChanged = false;
      const cleanedBooksRaw = currentBooks.map((b) => {
        let nextBook = b;
        const remappedSeriesId = mergeIdMap.get(b.series_id);
        if (remappedSeriesId && remappedSeriesId !== b.series_id) {
          booksChanged = true;
          nextBook = {
            ...nextBook,
            series_id: remappedSeriesId,
            id: `${remappedSeriesId}-vol-${nextBook.volume_number}`,
          };
        }
        if (/[=＝]/.test(nextBook.title)) {
          booksChanged = true;
          const parsed = parseMangaTitleAndVolume(nextBook.title);
          const jpTitle = stripParallelTitle(parsed.seriesTitle) || parsed.seriesTitle;
          nextBook = {
            ...nextBook,
            title: `${jpTitle} ${nextBook.volume_number}巻`,
          };
        }
        return nextBook;
      });

      const mergedBookMap = new Map<string, Book>();
      cleanedBooksRaw.forEach((b) => {
        const key = `${b.series_id}::${b.volume_number}`;
        const prevBook = mergedBookMap.get(key);
        if (!prevBook) {
          mergedBookMap.set(key, b);
        } else {
          booksChanged = true;
          mergedBookMap.set(key, {
            ...prevBook,
            is_owned: prevBook.is_owned || b.is_owned,
            registered_at: prevBook.registered_at || b.registered_at,
            cover_url: prevBook.cover_url || b.cover_url,
          });
        }
      });
      const cleanedBooks = Array.from(mergedBookMap.values());

      if (seriesChanged || booksChanged) {
        const finalSeries = seriesChanged ? dedupedSeries : currentSeries;
        const additions: Book[] = [];
        expandedSeries.forEach((info) => {
          const existingVols = new Set(
            cleanedBooks
              .filter((b) => b.series_id === info.seriesId)
              .map((b) => b.volume_number)
          );
          for (let v = 1; v <= info.total; v += 1) {
            if (existingVols.has(v)) continue;
            additions.push({
              id: `${info.seriesId}-vol-${v}`,
              series_id: info.seriesId,
              isbn:
                info.presetIsbns?.[v - 1] ||
                buildIsbn(info.seriesId.length + 10, v),
              title: `${info.cleanTitle} ${v}巻`,
              volume_number: v,
              cover_url: generatePastelCover(
                info.cleanTitle,
                v,
                info.author,
                info.accent
              ),
              sales_date: new Date().toISOString().slice(0, 10),
              is_owned: false,
              is_special_edition: false,
              tags: [],
              memo: '',
              registered_at: '',
            });
          }
        });
        setSeriesList(finalSeries);
        setBooks(additions.length > 0 ? [...cleanedBooks, ...additions] : cleanedBooks);
      }
    };

    void hydrateAndMigrate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 2800);
  };

  const triggerConfetti = () => {
    setConfettiKey((k) => k + 1);
  };

  const missingOrUpcomingCount = useMemo(() => {
    let count = 0;
    seriesList.forEach((s) => {
      if (s.status === 'dropped' || s.status === 'wishlist') return;
      const summary = getSeriesSummary(s, books);
      count += summary.missingVolumes.length + summary.upcomingBooks.length;
    });
    return count;
  }, [seriesList, books]);

  const handleToggleBookOwned = (bookId: string) => {
    const targetBook = books.find((b) => b.id === bookId);
    if (!targetBook) return;
    const turnedOn = !targetBook.is_owned;
    const toggledTitle = targetBook.title;
    const parentSeries = seriesList.find((s) => s.id === targetBook.series_id);
    const graduatedFromWishlist =
      turnedOn && parentSeries?.status === 'wishlist';

    setBooks((prev) =>
      prev.map((b) => {
        if (b.id !== bookId) return b;
        return {
          ...b,
          is_owned: !b.is_owned,
          registered_at: !b.is_owned ? new Date().toISOString() : '',
        };
      })
    );

    if (graduatedFromWishlist && parentSeries) {
      setSeriesList((prev) =>
        prev.map((s) =>
          s.id === parentSeries.id
            ? { ...s, status: 'reading', notify_new_release: true }
            : s
        )
      );
      triggerConfetti();
      showToast(
        `『${toggledTitle}』を購入！欲しいものリストから本棚へ移しました！`
      );
      return;
    }

    if (turnedOn) {
      triggerConfetti();
      showToast(`『${toggledTitle}』を所持済みにしました！`);
    }
  };

  const handleAddNextVolume = (seriesId: string) => {
    const target = seriesList.find((s) => s.id === seriesId);
    if (!target) return;
    const summary = getSeriesSummary(target, books);
    const nextVol = Math.max(summary.totalPublished, target.total_published) + 1;
    const seedNum = Math.abs(
      seriesId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    );
    const cleanTitle =
      parseMangaTitleAndVolume(target.title).seriesTitle || target.title;

    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId
          ? { ...s, total_published: Math.max(s.total_published, nextVol) }
          : s
      )
    );

    setBooks((prev) => {
      const exists = prev.find(
        (b) => b.series_id === seriesId && b.volume_number === nextVol
      );
      if (exists) {
        return prev.map((b) =>
          b.id === exists.id
            ? {
                ...b,
                is_owned: true,
                registered_at: b.registered_at || new Date().toISOString(),
              }
            : b
        );
      }
      const newBook: Book = {
        id: `${seriesId}-vol-${nextVol}`,
        series_id: seriesId,
        isbn: buildIsbn(seedNum % 9000, nextVol),
        title: `${cleanTitle} ${nextVol}巻`,
        volume_number: nextVol,
        cover_url: generatePastelCover(
          cleanTitle,
          nextVol,
          target.author,
          target.accent_color
        ),
        sales_date: new Date().toISOString().slice(0, 10),
        is_owned: true,
        is_special_edition: false,
        tags: [],
        memo: '',
        registered_at: new Date().toISOString(),
      };
      return [...prev, newBook];
    });

    triggerConfetti();
    showToast(`『${target.title}』${nextVol}巻を追加して所持済みにしました！`);
  };

  const handleBulkOwnedUpTo = (
    seriesId: string,
    upToVolume: number,
    fromVolume = 1
  ) => {
    const startVol = Math.max(1, Math.min(fromVolume, upToVolume));
    const endVol = Math.max(startVol, upToVolume);
    const targetSeries = seriesList.find((s) => s.id === seriesId);
    const wasWishlist = targetSeries?.status === 'wishlist';

    setBooks((prev) =>
      prev.map((b) => {
        if (b.series_id !== seriesId) return b;
        if (b.volume_number >= startVol && b.volume_number <= endVol) {
          return {
            ...b,
            is_owned: true,
            registered_at: b.registered_at || new Date().toISOString(),
          };
        }
        return b;
      })
    );

    if (wasWishlist) {
      setSeriesList((prev) =>
        prev.map((s) =>
          s.id === seriesId
            ? { ...s, status: 'reading', notify_new_release: true }
            : s
        )
      );
    }

    triggerConfetti();
    showToast(
      wasWishlist
        ? `『${targetSeries?.title || 'シリーズ'}』${startVol}〜${endVol}巻を登録し、本棚へ移しました！`
        : `『${targetSeries?.title || 'シリーズ'}』${startVol}〜${endVol}巻を所持登録しました！`
    );
  };

  const handleUpdateSeriesMemo = (seriesId: string, memo: string) => {
    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId ? { ...s, wishlist_memo: memo } : s
      )
    );
  };

  const handleBuyWishlistFirstVolume = (seriesId: string) => {
    const target = seriesList.find((s) => s.id === seriesId);
    if (!target) return;
    const firstBook = books.find(
      (b) => b.series_id === seriesId && b.volume_number === 1
    );
    if (firstBook) {
      handleToggleBookOwned(firstBook.id);
    } else {
      handleBulkOwnedUpTo(seriesId, 1, 1);
    }
  };

  const handleUpdateSeriesStatus = (seriesId: string, status: SeriesStatus) => {
    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId
          ? {
              ...s,
              status,
              notify_new_release: status === 'reading' ? s.notify_new_release : false,
            }
          : s
      )
    );
  };

  const handleToggleSeriesNotify = (seriesId: string) => {
    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId
          ? { ...s, notify_new_release: !s.notify_new_release }
          : s
      )
    );
  };

  const handleToggleSeriesPin = (seriesId: string) => {
    const target = seriesList.find((s) => s.id === seriesId);
    const nextPinned = !target?.is_pinned;
    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId ? { ...s, is_pinned: !s.is_pinned } : s
      )
    );
    if (target) {
      showToast(
        nextPinned
          ? `『${target.title}』をピン留めしました`
          : `『${target.title}』のピン留めを解除しました`
      );
    }
  };

  const handleDeleteSeries = (seriesId: string) => {
    const target = seriesList.find((s) => s.id === seriesId);
    setSeriesList((prev) => prev.filter((s) => s.id !== seriesId));
    setBooks((prev) => prev.filter((b) => b.series_id !== seriesId));
    showToast(`『${target?.title || '作品'}』を本棚から削除しました`);
  };

  const handleApplyDiscoveredVolumes = (
    seriesId: string,
    totalPublished: number,
    volumesMeta?: OpenBdVolumeMeta[]
  ) => {
    const target = seriesList.find((s) => s.id === seriesId);
    if (!target) return;
    const todayIso = getTodayIso();
    const cleanTitle =
      parseMangaTitleAndVolume(target.title).seriesTitle || target.title;
    const newTotal = Math.max(target.total_published, totalPublished);
    const metaList = volumesMeta || [];
    const metaMap = new Map(metaList.map((vm) => [vm.volumeNumber, vm]));
    const seedNum = Math.abs(
      seriesId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    );

    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === seriesId
          ? { ...s, total_published: Math.max(s.total_published, newTotal) }
          : s
      )
    );

    setBooks((prev) => {
      const existingByVol = new Map<number, Book>();
      prev.forEach((b) => {
        if (b.series_id === seriesId) {
          existingByVol.set(b.volume_number, b);
        }
      });

      // 既存の未所持巻についても、新しく取得できた発売日・ISBN・書影を最新へ更新
      const updated = prev.map((b) => {
        if (b.series_id !== seriesId) return b;
        const apiMeta = metaMap.get(b.volume_number);
        if (!apiMeta) return b;
        const nextSalesDate =
          apiMeta.salesDate &&
          (!b.sales_date ||
            apiMeta.salesDate >= todayIso ||
            b.sales_date === '2020-01-01' ||
            b.sales_date === '2026-09-01')
            ? apiMeta.salesDate
            : b.sales_date;
        return {
          ...b,
          isbn: apiMeta.isbn || b.isbn,
          cover_url: apiMeta.coverUrl || b.cover_url,
          sales_date: nextSalesDate,
        };
      });

      const added: Book[] = [];
      const addVolIfMissing = (v: number) => {
        if (existingByVol.has(v)) return;
        existingByVol.set(v, {} as Book);
        const apiMeta = metaMap.get(v);
        added.push({
          id: `${seriesId}-vol-${v}`,
          series_id: seriesId,
          isbn: apiMeta?.isbn || buildIsbn(seedNum % 9000, v),
          title: apiMeta?.title || `${cleanTitle} ${v}巻`,
          volume_number: v,
          cover_url:
            apiMeta?.coverUrl ||
            generatePastelCover(
              cleanTitle,
              v,
              target.author,
              target.accent_color
            ),
          sales_date: apiMeta?.salesDate || '2020-01-01',
          is_owned: false,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: '',
        });
      };

      for (let v = 1; v <= newTotal; v += 1) {
        addVolIfMissing(v);
      }

      // 既刊最新巻より先の「発売予定新刊（12/16など）」も未所持枠として確実に追加
      metaList.forEach((vm) => {
        if (vm.volumeNumber > newTotal || (vm.salesDate && vm.salesDate >= todayIso)) {
          addVolIfMissing(vm.volumeNumber);
        }
      });

      return added.length > 0 ? [...updated, ...added] : updated;
    });
  };

  const handleAddManualUpcomingRelease = (
    seriesId: string,
    volumeNumber: number,
    releaseDate: string
  ) => {
    const target = seriesList.find((s) => s.id === seriesId);
    if (!target || volumeNumber < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
      return;
    }
    const cleanTitle =
      parseMangaTitleAndVolume(target.title).seriesTitle || target.title;
    const seedNum = Math.abs(
      seriesId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    );

    setBooks((prev) => {
      const existing = prev.find(
        (b) => b.series_id === seriesId && b.volume_number === volumeNumber
      );
      if (existing) {
        return prev.map((b) =>
          b.id === existing.id
            ? { ...b, sales_date: releaseDate, is_owned: false }
            : b
        );
      }
      return [
        ...prev,
        {
          id: `${seriesId}-vol-${volumeNumber}`,
          series_id: seriesId,
          isbn: buildIsbn(seedNum % 9000, volumeNumber),
          title: `${cleanTitle} ${volumeNumber}巻`,
          volume_number: volumeNumber,
          cover_url: generatePastelCover(
            cleanTitle,
            volumeNumber,
            target.author,
            target.accent_color
          ),
          sales_date: releaseDate,
          is_owned: false,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: '',
        },
      ];
    });
    showToast(`『${target.title} ${volumeNumber}巻』（${releaseDate}発売）を予定に追加しました！`);
  };

  const dailyPushCheckedRef = useRef(false);

  // 起動・復帰時：1日1回、購読中＆通知ONの全作品についてNDL/JPRO＋iTunesから新刊・発売予定を自動照会
  useEffect(() => {
    if (dailyPushCheckedRef.current) return;
    if (seriesList.length === 0) return;

    const readingNotifySeries = seriesList.filter(
      (s) => s.status === 'reading' && s.notify_new_release
    );
    if (readingNotifySeries.length === 0) return;

    const todayIso = getTodayIso();
    try {
      if (localStorage.getItem(STORAGE_KEYS.LAST_PUSH_DATE) === todayIso) {
        dailyPushCheckedRef.current = true;
        return;
      }
    } catch {
      // ignore storage errors
    }

    dailyPushCheckedRef.current = true;

    const runDailyCheckAndNotify = async () => {
      const notifyDays =
        typeof settings.releaseNotifyDaysAhead === 'number'
          ? Math.max(0, settings.releaseNotifyDaysAhead)
          : 3;
      const endDate = new Date();
      endDate.setDate(endDate.getDate() + notifyDays);
      const windowEndIso = `${endDate.getFullYear()}-${String(
        endDate.getMonth() + 1
      ).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`;

      const readingSeriesIds = new Set(readingNotifySeries.map((s) => s.id));
      const soonTitles = new Set<string>(
        books
          .filter(
            (b) =>
              readingSeriesIds.has(b.series_id) &&
              !b.is_owned &&
              b.sales_date >= todayIso &&
              b.sales_date <= windowEndIso
          )
          .map((b) => b.title)
      );

      const discovered: string[] = [];
      // 全購読作品を3件ずつのバッチで並列照会
      for (let i = 0; i < readingNotifySeries.length; i += 3) {
        const batch = readingNotifySeries.slice(i, i + 3);
        const results = await Promise.all(
          batch.map(async (s) => {
            try {
              const res = await fetchUpcomingReleasesForSeries(
                s,
                settings.rakutenAppId
              );
              return { series: s, res };
            } catch {
              return { series: s, res: null };
            }
          })
        );

        results.forEach(({ series: s, res }) => {
          if (!res) return;
          if (
            res.latestPublishedTotal > s.total_published ||
            res.upcomingVolumes.length > 0
          ) {
            handleApplyDiscoveredVolumes(
              s.id,
              res.latestPublishedTotal,
              res.discoveredVolumes
            );
          }
          if (res.latestPublishedTotal > s.total_published) {
            discovered.push(`${s.title} ${res.latestPublishedTotal}巻`);
          }
          res.upcomingVolumes.forEach((uv) => {
            if (uv.salesDate >= todayIso && uv.salesDate <= windowEndIso) {
              soonTitles.add(uv.title);
            }
          });
        });
      }

      const soonList = Array.from(soonTitles);

      if (discovered.length > 0) {
        showToast(`新刊が見つかりました: ${discovered.join('・')}`);
      } else if (soonList.length > 0) {
        showToast(`まもなく発売の新刊が ${soonList.length}件 あります！`);
      }

      try {
        localStorage.setItem(STORAGE_KEYS.LAST_PUSH_DATE, todayIso);
      } catch {
        // ignore storage errors
      }

      if (
        (discovered.length > 0 || soonList.length > 0) &&
        settings.browserPushEnabled !== false &&
        getPhoneNotificationStatus() === 'granted'
      ) {
        const parts: string[] = [];
        if (discovered.length > 0) {
          parts.push(`新刊追加: ${discovered.slice(0, 2).join('、')}`);
        }
        if (soonList.length > 0) {
          parts.push(`まもなく発売: ${soonList.slice(0, 2).join('、')}`);
        }
        await sendLocalPushNotification({
          title: '📚 MofuShelf 新刊お知らせ',
          body: parts.join(' ／ '),
        });
      }
    };

    void runDailyCheckAndNotify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesList.length]);

  const handleUpdateBookMeta = (bookId: string, tags: BookTag[], memo: string) => {
    setBooks((prev) =>
      prev.map((b) =>
        b.id === bookId
          ? {
              ...b,
              tags,
              is_special_edition: tags.includes('特装版'),
              memo,
            }
          : b
      )
    );
    showToast('タグ・メモを保存しました');
  };

  const handleRegisterBookByData = (payload: {
    seriesId: string;
    seriesTitle: string;
    author: string;
    publisher: string;
    totalPublished: number;
    accentColor: string;
    volumeNumber: number;
    isbn: string;
    isOwned: boolean;
    coverUrl?: string;
    salesDate?: string;
    isSpecialEdition?: boolean;
    volumesMeta?: OpenBdVolumeMeta[];
  }): { status: 'added' | 'updated' | 'duplicate'; book: Book } => {
    const parsedPayloadSeries = parseMangaTitleAndVolume(payload.seriesTitle);
    const detectedMedia: MangaMediaType = detectMediaType({
      rawTitle: payload.seriesTitle,
      seriesTitle: parsedPayloadSeries.seriesTitle,
      publisher: payload.publisher,
    });
    const baseCleanTitle = parsedPayloadSeries.seriesTitle || payload.seriesTitle;
    const cleanPayloadSeriesTitle = formatSeriesTitleWithMedia(
      baseCleanTitle,
      detectedMedia
    );
    const matchedSeries = findMatchingExistingSeries(seriesList, {
      id: payload.seriesId,
      title: cleanPayloadSeriesTitle,
      mediaType: detectedMedia,
      publisher: payload.publisher,
    });

    const targetSeriesId = matchedSeries?.id || payload.seriesId;
    const volumeMetaMap = new Map(
      (payload.volumesMeta || []).map((vm) => [vm.volumeNumber, vm])
    );

    const existingBook = books.find(
      (b) =>
        (payload.isbn && b.isbn === payload.isbn) ||
        (b.series_id === targetSeriesId && b.volume_number === payload.volumeNumber)
    );

    if (existingBook && existingBook.is_owned) {
      return { status: 'duplicate', book: existingBook };
    }

    const resolvedCover =
      payload.coverUrl ||
      generatePastelCover(
        cleanPayloadSeriesTitle,
        payload.volumeNumber,
        payload.author,
        payload.accentColor
      );
    const resolvedDate = payload.salesDate || new Date().toISOString().slice(0, 10);
    const total = Math.max(
      payload.totalPublished,
      payload.volumeNumber,
      matchedSeries?.total_published || 0,
      payload.volumesMeta?.length || 0
    );

    if (!matchedSeries) {
      const newSeries: Series = {
        id: targetSeriesId,
        title: cleanPayloadSeriesTitle,
        author: payload.author,
        publisher: payload.publisher,
        cover_url: resolvedCover,
        notify_new_release: true,
        status: 'reading',
        total_published: total,
        media_type: detectedMedia,
        accent_color: payload.accentColor,
        created_at: new Date().toISOString(),
      };
      setSeriesList((prev) => [newSeries, ...prev]);

      // 既刊全巻（1〜total）の枠を生成し、登録巻のみ所持済み・残りは未所持枠にする
      const createdBooks: Book[] = [];
      for (let v = 1; v <= total; v += 1) {
        const isTarget = v === payload.volumeNumber;
        const apiMeta = volumeMetaMap.get(v);
        createdBooks.push({
          id: `${targetSeriesId}-vol-${v}`,
          series_id: targetSeriesId,
          isbn: isTarget
            ? payload.isbn
            : apiMeta?.isbn || buildIsbn(targetSeriesId.length + 10, v),
          title: isTarget
            ? `${cleanPayloadSeriesTitle} ${v}`
            : apiMeta?.title || `${cleanPayloadSeriesTitle} ${v}`,
          volume_number: v,
          cover_url: isTarget
            ? resolvedCover
            : apiMeta?.coverUrl ||
              generatePastelCover(
                cleanPayloadSeriesTitle,
                v,
                payload.author,
                payload.accentColor
              ),
          sales_date: isTarget
            ? resolvedDate
            : apiMeta?.salesDate || new Date().toISOString().slice(0, 10),
          is_owned: isTarget && payload.isOwned,
          is_special_edition: isTarget ? Boolean(payload.isSpecialEdition) : false,
          tags: isTarget && payload.isSpecialEdition ? ['特装版'] : [],
          memo: '',
          registered_at: isTarget && payload.isOwned ? new Date().toISOString() : '',
        });
      }
      setBooks((prev) => [...prev, ...createdBooks]);
      const targetBook =
        createdBooks.find((b) => b.volume_number === payload.volumeNumber) ||
        createdBooks[0];
      triggerConfetti();
      showToast(
        `『${cleanPayloadSeriesTitle} ${payload.volumeNumber}巻』を登録！（全${total}巻中）`
      );
      return { status: 'added', book: targetBook };
    }

    // 既存シリーズに未登録の既刊枠があれば補充する
    const existingVolsForSeries = new Set(
      books.filter((b) => b.series_id === targetSeriesId).map((b) => b.volume_number)
    );
    const missingFrameworkBooks: Book[] = [];
    for (let v = 1; v <= total; v += 1) {
      if (existingVolsForSeries.has(v)) continue;
      const isTarget = v === payload.volumeNumber;
      const apiMeta = volumeMetaMap.get(v);
      missingFrameworkBooks.push({
        id: `${targetSeriesId}-vol-${v}`,
        series_id: targetSeriesId,
        isbn: isTarget
          ? payload.isbn
          : apiMeta?.isbn || buildIsbn(targetSeriesId.length + 10, v),
        title: `${cleanPayloadSeriesTitle} ${v}`,
        volume_number: v,
        cover_url: isTarget
          ? resolvedCover
          : apiMeta?.coverUrl ||
            generatePastelCover(
              cleanPayloadSeriesTitle,
              v,
              payload.author,
              payload.accentColor
            ),
        sales_date: isTarget
          ? resolvedDate
          : apiMeta?.salesDate || new Date().toISOString().slice(0, 10),
        is_owned: isTarget && payload.isOwned,
        is_special_edition: isTarget ? Boolean(payload.isSpecialEdition) : false,
        tags: isTarget && payload.isSpecialEdition ? ['特装版'] : [],
        memo: '',
        registered_at: isTarget && payload.isOwned ? new Date().toISOString() : '',
      });
    }

    if (existingBook) {
      const updatedBook: Book = {
        ...existingBook,
        cover_url: payload.coverUrl || existingBook.cover_url,
        sales_date: payload.salesDate || existingBook.sales_date,
        is_owned: payload.isOwned,
        is_special_edition: payload.isSpecialEdition ?? existingBook.is_special_edition,
        registered_at: payload.isOwned ? new Date().toISOString() : '',
      };
      setBooks((prev) => [
        ...prev.map((b) => (b.id === existingBook.id ? updatedBook : b)),
        ...missingFrameworkBooks,
      ]);
      setSeriesList((prev) =>
        prev.map((s) =>
          s.id === matchedSeries.id
            ? {
                ...s,
                title: cleanPayloadSeriesTitle,
                status:
                  s.status === 'wishlist' && payload.isOwned
                    ? 'reading'
                    : s.status,
                notify_new_release:
                  s.status === 'wishlist' && payload.isOwned
                    ? true
                    : s.notify_new_release,
                total_published: Math.max(s.total_published, total),
                cover_url:
                  payload.coverUrl && payload.volumeNumber >= s.total_published
                    ? payload.coverUrl
                    : s.cover_url,
              }
            : s
        )
      );
      triggerConfetti();
      showToast(`『${updatedBook.title}』を所持済みに登録しました！`);
      return { status: 'updated', book: updatedBook };
    }

    setBooks((prev) => [...prev, ...missingFrameworkBooks]);
    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === matchedSeries.id
          ? {
              ...s,
              title: cleanPayloadSeriesTitle,
              total_published: Math.max(s.total_published, total),
              cover_url: payload.coverUrl || s.cover_url,
            }
          : s
      )
    );
    const addedTarget =
      missingFrameworkBooks.find((b) => b.volume_number === payload.volumeNumber) ||
      missingFrameworkBooks[0];
    triggerConfetti();
    showToast(
      `『${cleanPayloadSeriesTitle} ${payload.volumeNumber}巻』を本棚に登録しました！`
    );
    return { status: 'added', book: addedTarget };
  };

  const handleBulkRegisterCatalog = (
    catalog: CatalogSeries | FetchedCatalogSeries,
    upToVolume: number,
    fromVolume = 1
  ) => {
    const startVol = Math.max(1, Math.min(fromVolume, upToVolume));
    const endVol = Math.max(startVol, upToVolume);
    const detectedMedia: MangaMediaType =
      catalog.media_type ||
      detectMediaType({
        rawTitle: catalog.title,
        publisher: catalog.publisher,
      });
    const baseCleanTitle =
      parseMangaTitleAndVolume(catalog.title).seriesTitle || catalog.title;
    const cleanTitle = formatSeriesTitleWithMedia(baseCleanTitle, detectedMedia);
    const matchedSeries = findMatchingExistingSeries(seriesList, {
      id: catalog.id,
      title: cleanTitle,
      mediaType: detectedMedia,
      publisher: catalog.publisher,
    });

    const volumeMap = new Map(
      ('volumes' in catalog && catalog.volumes ? catalog.volumes : []).map((vm) => [
        vm.volumeNumber,
        vm,
      ])
    );

    if (!matchedSeries) {
      const total = Math.max(catalog.total_published, endVol, 1);
      const repCover =
        volumeMap.get(endVol)?.coverUrl ||
        volumeMap.get(startVol)?.coverUrl ||
        volumeMap.get(1)?.coverUrl ||
        generatePastelCover(
          cleanTitle,
          endVol,
          catalog.author,
          catalog.accent_color
        );

      const newSeries: Series = {
        id: catalog.id,
        title: cleanTitle,
        author: catalog.author,
        publisher: catalog.publisher,
        cover_url: repCover,
        notify_new_release: catalog.status === 'reading',
        status: catalog.status,
        total_published: total,
        media_type: detectedMedia,
        accent_color: catalog.accent_color,
        created_at: new Date().toISOString(),
      };
      setSeriesList((prev) => [newSeries, ...prev]);

      const seedNum = Math.abs(
        catalog.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
      );
      const newBooks: Book[] = [];
      for (let v = 1; v <= total; v += 1) {
        const owned = v >= startVol && v <= endVol;
        const apiMeta = volumeMap.get(v);
        newBooks.push({
          id: `${catalog.id}-vol-${v}`,
          series_id: catalog.id,
          isbn: apiMeta?.isbn || buildIsbn(seedNum % 9000, v),
          title: apiMeta?.title || `${cleanTitle} ${v}巻`,
          volume_number: v,
          cover_url:
            apiMeta?.coverUrl ||
            generatePastelCover(
              cleanTitle,
              v,
              catalog.author,
              catalog.accent_color
            ),
          sales_date: apiMeta?.salesDate || '2020-01-01',
          is_owned: owned,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: owned ? new Date().toISOString() : '',
        });
      }
      const extraUpcoming =
        'upcoming_volumes' in catalog && catalog.upcoming_volumes
          ? catalog.upcoming_volumes
          : [];
      extraUpcoming.forEach((uv) => {
        if (newBooks.some((b) => b.volume_number === uv.volumeNumber)) return;
        newBooks.push({
          id: `${catalog.id}-vol-${uv.volumeNumber}`,
          series_id: catalog.id,
          isbn: uv.isbn || buildIsbn(seedNum % 9000, uv.volumeNumber),
          title: uv.title || `${cleanTitle} ${uv.volumeNumber}巻`,
          volume_number: uv.volumeNumber,
          cover_url:
            uv.coverUrl ||
            generatePastelCover(
              cleanTitle,
              uv.volumeNumber,
              catalog.author,
              catalog.accent_color
            ),
          sales_date: uv.salesDate,
          is_owned: false,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: '',
        });
      });
      if (
        catalog.upcoming_volume &&
        !newBooks.some(
          (b) => b.volume_number === catalog.upcoming_volume!.volume_number
        )
      ) {
        newBooks.push({
          id: `${catalog.id}-vol-${catalog.upcoming_volume.volume_number}`,
          series_id: catalog.id,
          isbn: catalog.upcoming_volume.isbn,
          title: `${cleanTitle} ${catalog.upcoming_volume.volume_number}巻`,
          volume_number: catalog.upcoming_volume.volume_number,
          cover_url: generatePastelCover(
            cleanTitle,
            catalog.upcoming_volume.volume_number,
            catalog.author,
            catalog.accent_color
          ),
          sales_date: catalog.upcoming_volume.sales_date,
          is_owned: false,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: '',
        });
      }
      setBooks((prev) => [...prev, ...newBooks]);
      triggerConfetti();
      showToast(
        `『${cleanTitle}』${startVol}〜${endVol}巻をまとめて登録しました！`
      );
      return;
    }

    // 既存シリーズの場合も既刊総数(total_published)を最新へ拡張し、未生成巻の枠を追加する
    const newTotal = Math.max(
      matchedSeries.total_published,
      catalog.total_published,
      endVol
    );
    const seedNum = Math.abs(
      matchedSeries.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    );

    setSeriesList((prev) =>
      prev.map((s) =>
        s.id === matchedSeries.id
          ? {
              ...s,
              title: cleanTitle,
              status: s.status === 'wishlist' ? 'reading' : s.status,
              notify_new_release:
                s.status === 'wishlist' ? true : s.notify_new_release,
              media_type: s.media_type || detectedMedia,
              author:
                s.author === '著者情報なし' || s.author === '著者不明'
                  ? catalog.author
                  : s.author,
              publisher:
                s.publisher === '出版社不明' ? catalog.publisher : s.publisher,
              total_published: newTotal,
              cover_url:
                volumeMap.get(endVol)?.coverUrl ||
                volumeMap.get(startVol)?.coverUrl ||
                volumeMap.get(1)?.coverUrl ||
                s.cover_url,
            }
          : s
      )
    );

    setBooks((prev) => {
      const existingByVol = new Map<number, Book>();
      prev.forEach((b) => {
        if (b.series_id === matchedSeries.id) {
          existingByVol.set(b.volume_number, b);
        }
      });

      const updatedExisting = prev.map((b) => {
        if (b.series_id !== matchedSeries.id) return b;
        const apiMeta = volumeMap.get(b.volume_number);
        const shouldOwn =
          b.volume_number >= startVol && b.volume_number <= endVol
            ? true
            : b.is_owned;
        return {
          ...b,
          isbn: apiMeta?.isbn || b.isbn,
          cover_url: apiMeta?.coverUrl || b.cover_url,
          sales_date: apiMeta?.salesDate || b.sales_date,
          is_owned: shouldOwn,
          registered_at:
            shouldOwn && !b.registered_at
              ? new Date().toISOString()
              : b.registered_at,
        };
      });

      const missingBooks: Book[] = [];
      for (let v = 1; v <= newTotal; v += 1) {
        if (existingByVol.has(v)) continue;
        const owned = v >= startVol && v <= endVol;
        const apiMeta = volumeMap.get(v);
        missingBooks.push({
          id: `${matchedSeries.id}-vol-${v}`,
          series_id: matchedSeries.id,
          isbn: apiMeta?.isbn || buildIsbn(seedNum % 9000, v),
          title: apiMeta?.title || `${cleanTitle} ${v}巻`,
          volume_number: v,
          cover_url:
            apiMeta?.coverUrl ||
            generatePastelCover(
              cleanTitle,
              v,
              catalog.author,
              matchedSeries.accent_color || catalog.accent_color
            ),
          sales_date: apiMeta?.salesDate || '2020-01-01',
          is_owned: owned,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: owned ? new Date().toISOString() : '',
        });
      }

      const extraUpcoming =
        'upcoming_volumes' in catalog && catalog.upcoming_volumes
          ? catalog.upcoming_volumes
          : [];
      extraUpcoming.forEach((uv) => {
        if (
          existingByVol.has(uv.volumeNumber) ||
          missingBooks.some((b) => b.volume_number === uv.volumeNumber)
        ) {
          return;
        }
        missingBooks.push({
          id: `${matchedSeries.id}-vol-${uv.volumeNumber}`,
          series_id: matchedSeries.id,
          isbn: uv.isbn || buildIsbn(seedNum % 9000, uv.volumeNumber),
          title: uv.title || `${cleanTitle} ${uv.volumeNumber}巻`,
          volume_number: uv.volumeNumber,
          cover_url:
            uv.coverUrl ||
            generatePastelCover(
              cleanTitle,
              uv.volumeNumber,
              catalog.author,
              matchedSeries.accent_color || catalog.accent_color
            ),
          sales_date: uv.salesDate,
          is_owned: false,
          is_special_edition: false,
          tags: [],
          memo: '',
          registered_at: '',
        });
      });

      return [...updatedExisting, ...missingBooks];
    });

    triggerConfetti();
    showToast(
      `『${cleanTitle}』${startVol}〜${endVol}巻を所持登録しました！（全${newTotal}巻）`
    );
  };

  const handleAddToWishlist = (
    catalog: CatalogSeries | FetchedCatalogSeries,
    memo = ''
  ) => {
    const detectedMedia: MangaMediaType =
      catalog.media_type ||
      detectMediaType({
        rawTitle: catalog.title,
        publisher: catalog.publisher,
      });
    const baseCleanTitle =
      parseMangaTitleAndVolume(catalog.title).seriesTitle || catalog.title;
    const cleanTitle = formatSeriesTitleWithMedia(baseCleanTitle, detectedMedia);
    const matchedSeries = findMatchingExistingSeries(seriesList, {
      id: catalog.id,
      title: cleanTitle,
      mediaType: detectedMedia,
      publisher: catalog.publisher,
    });

    if (matchedSeries) {
      if (matchedSeries.status === 'wishlist') {
        showToast(`『${matchedSeries.title}』はすでに欲しいものリストに入っています`);
      } else {
        showToast(`『${matchedSeries.title}』はすでに本棚に登録されています`);
      }
      return;
    }

    const volumeMap = new Map(
      ('volumes' in catalog && catalog.volumes ? catalog.volumes : []).map((vm) => [
        vm.volumeNumber,
        vm,
      ])
    );
    const total = Math.max(catalog.total_published, 1);
    const repCover =
      volumeMap.get(1)?.coverUrl ||
      volumeMap.get(total)?.coverUrl ||
      generatePastelCover(cleanTitle, 1, catalog.author, catalog.accent_color);

    const newSeries: Series = {
      id: catalog.id,
      title: cleanTitle,
      author: catalog.author,
      publisher: catalog.publisher,
      cover_url: repCover,
      notify_new_release: false,
      status: 'wishlist',
      total_published: total,
      media_type: detectedMedia,
      wishlist_memo: memo.trim(),
      accent_color: catalog.accent_color,
      created_at: new Date().toISOString(),
    };
    setSeriesList((prev) => [newSeries, ...prev]);

    const seedNum = Math.abs(
      catalog.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    );
    const newBooks: Book[] = [];
    for (let v = 1; v <= total; v += 1) {
      const apiMeta = volumeMap.get(v);
      newBooks.push({
        id: `${catalog.id}-vol-${v}`,
        series_id: catalog.id,
        isbn: apiMeta?.isbn || buildIsbn(seedNum % 9000, v),
        title: apiMeta?.title || `${cleanTitle} ${v}巻`,
        volume_number: v,
        cover_url:
          apiMeta?.coverUrl ||
          generatePastelCover(cleanTitle, v, catalog.author, catalog.accent_color),
        sales_date: apiMeta?.salesDate || '2020-01-01',
        is_owned: false,
        is_special_edition: false,
        tags: [],
        memo: '',
        registered_at: '',
      });
    }

    const extraUpcoming =
      'upcoming_volumes' in catalog && catalog.upcoming_volumes
        ? catalog.upcoming_volumes
        : [];
    extraUpcoming.forEach((uv) => {
      if (newBooks.some((b) => b.volume_number === uv.volumeNumber)) return;
      newBooks.push({
        id: `${catalog.id}-vol-${uv.volumeNumber}`,
        series_id: catalog.id,
        isbn: uv.isbn || buildIsbn(seedNum % 9000, uv.volumeNumber),
        title: uv.title || `${cleanTitle} ${uv.volumeNumber}巻`,
        volume_number: uv.volumeNumber,
        cover_url:
          uv.coverUrl ||
          generatePastelCover(
            cleanTitle,
            uv.volumeNumber,
            catalog.author,
            catalog.accent_color
          ),
        sales_date: uv.salesDate,
        is_owned: false,
        is_special_edition: false,
        tags: [],
        memo: '',
        registered_at: '',
      });
    });

    setBooks((prev) => [...prev, ...newBooks]);
    showToast(`『${cleanTitle}』を欲しいものリストに追加しました！`);
  };

  const handleResetDemoData = () => {
    setSeriesList([]);
    setBooks([]);
    localStorage.setItem(STORAGE_KEYS.SERIES, '[]');
    localStorage.setItem(STORAGE_KEYS.BOOKS, '[]');
    void saveShelfToIndexedDb([], []);
    showToast('本棚データをすべて削除して初期状態（0冊）に戻しました');
  };

  const releaseNotifyDaysAhead =
    typeof settings.releaseNotifyDaysAhead === 'number'
      ? Math.max(0, settings.releaseNotifyDaysAhead)
      : 3;

  if (isLocked) {
    return (
      <div className="app-shell flex items-center justify-center bg-mofu-bg p-4">
        <div className="w-full max-w-xs rounded-3xl bg-white p-6 text-center shadow-mofu-lg border border-mofu-pink/20 space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-mofu-pink/20 text-mofu-pink-dark">
            <Lock className="h-7 w-7" />
          </div>
          <div>
            <h1 className="text-base font-extrabold text-mofu-text">
              MofuShelf ロック中
            </h1>
            <p className="mt-1 text-xs text-mofu-muted">
              4桁のパスコードを入力してください（初期値: 1234）
            </p>
          </div>
          <input
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={passcodeInput}
            onChange={(e) => {
              const val = e.target.value.replace(/[^0-9]/g, '');
              setPasscodeInput(val);
              if (val === settings.passcode) {
                setIsLocked(false);
                setPasscodeInput('');
              }
            }}
            placeholder="••••"
            className="h-12 w-full rounded-2xl border border-mofu-pink/30 bg-mofu-bg text-center text-lg font-extrabold tracking-[0.5em] text-mofu-text focus:border-mofu-pink focus:outline-none"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-[#F7EFE5]/60 sm:py-4 flex flex-col items-center">
      {/* アプリシェル本体 */}
      <div className="w-full max-w-5xl min-h-[100dvh] sm:min-h-[calc(100dvh-2rem)] flex flex-col bg-mofu-bg text-mofu-text overflow-x-clip sm:rounded-3xl sm:shadow-mofu-lg sm:border sm:border-mofu-pink/15">
        <ConfettiEffect triggerKey={confettiKey} />

        {/* 上部ヘッダー */}
        <header className="sticky top-0 z-30 safe-top-header flex items-center justify-between gap-2 border-b border-mofu-sub/80 bg-mofu-bg/95 px-3.5 pb-2.5 backdrop-blur-md">
          <button
            type="button"
            onClick={() => switchTab('bookshelf')}
            className="flex items-center gap-2.5 min-w-0 text-left active:opacity-80 transition"
          >
            <img
              src={`${import.meta.env.BASE_URL}icons/icon-192.svg`}
              alt="MofuShelf"
              className="h-9 w-9 shrink-0 rounded-xl shadow-sm"
            />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-extrabold leading-tight text-mofu-text">
                MofuShelf
              </h1>
              <p className="truncate text-[10px] font-bold text-mofu-muted">
                もふシェルフ・漫画管理
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => switchTab('shopping')}
            className="min-h-[40px] shrink-0 inline-flex items-center gap-1.5 rounded-full bg-mofu-sub px-3 py-1.5 text-[11px] font-extrabold text-mofu-text hover:bg-mofu-pink/15 active:scale-95 transition"
          >
            <Bell className="h-3.5 w-3.5 text-mofu-pink-dark" />
            <span>新刊</span>
            {missingOrUpcomingCount > 0 && (
              <span className="rounded-full bg-mofu-pink px-1.5 py-0.5 text-[10px] leading-none text-white">
                {missingOrUpcomingCount}
              </span>
            )}
          </button>
        </header>

        {/* フローティングトースト（レイアウトを押し下げない） */}
        {toastMessage && (
          <div className="pointer-events-none fixed top-16 inset-x-0 z-[60] flex justify-center px-4">
            <div className="flex max-w-md items-center gap-2 rounded-full bg-[#4A3F35]/95 px-4 py-2.5 text-xs font-bold text-white shadow-mofu-lg backdrop-blur-md animate-pop-bounce">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-mofu-yellow" />
              <span className="line-clamp-2">{toastMessage}</span>
            </div>
          </div>
        )}

        {/* メインコンテンツ */}
        <main className="flex-1 px-3.5 pt-3.5 pb-28">
          {activeTab === 'bookshelf' && (
            <BookshelfView
              seriesList={seriesList}
              books={books}
              onToggleBookOwned={handleToggleBookOwned}
              onBulkOwnedUpTo={handleBulkOwnedUpTo}
              onAddNextVolume={handleAddNextVolume}
              onUpdateSeriesStatus={handleUpdateSeriesStatus}
              onUpdateSeriesMemo={handleUpdateSeriesMemo}
              onToggleSeriesNotify={handleToggleSeriesNotify}
              onToggleSeriesPin={handleToggleSeriesPin}
              onUpdateBookMeta={handleUpdateBookMeta}
              onDeleteSeries={handleDeleteSeries}
              onNavigateToScan={(tab) => {
                switchTab('scan', tab || 'bulk_search');
              }}
            />
          )}

          {activeTab === 'scan' && (
            <ScanAndAddView
              key={scanInitialTab}
              initialTab={scanInitialTab}
              seriesList={seriesList}
              books={books}
              rakutenAppId={settings.rakutenAppId}
              geminiApiKey={settings.geminiApiKey}
              onSaveGeminiApiKey={(key) => {
                setSettings((prev) => ({ ...prev, geminiApiKey: key }));
                showToast('Gemini APIキーを保存しました');
              }}
              onRegisterBookByData={handleRegisterBookByData}
              onBulkRegisterCatalog={handleBulkRegisterCatalog}
              onAddToWishlist={handleAddToWishlist}
              onGoToBookshelf={() => switchTab('bookshelf')}
            />
          )}

          {activeTab === 'shopping' && (
            <ShoppingAndNewView
              seriesList={seriesList}
              books={books}
              rakutenAppId={settings.rakutenAppId}
              discordWebhookUrl={settings.discordWebhookUrl}
              browserPushEnabled={settings.browserPushEnabled !== false}
              releaseNotifyDaysAhead={releaseNotifyDaysAhead}
              onOpenSettings={() => switchTab('settings')}
              onMarkBookPurchased={handleToggleBookOwned}
              onApplyDiscoveredVolumes={handleApplyDiscoveredVolumes}
              onAddManualUpcomingRelease={handleAddManualUpcomingRelease}
              onBuyWishlistFirstVolume={handleBuyWishlistFirstVolume}
              onUpdateSeriesMemo={handleUpdateSeriesMemo}
              onRemoveWishlistSeries={handleDeleteSeries}
              onNavigateToAddWishlist={() => switchTab('scan', 'bulk_search')}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={settings}
              seriesList={seriesList}
              books={books}
              onSaveSettings={setSettings}
              onImportData={({ series, books: importedBooks }) => {
                setSeriesList(series);
                setBooks(importedBooks);
              }}
              onResetDemoData={handleResetDemoData}
              onShowToast={showToast}
            />
          )}
        </main>

        {/* 下部フローティング iOS 26 Liquid Glass ナビゲーションバー（流体スライド・常時固定表示） */}
        <nav
          aria-label="メインナビゲーション"
          className="pointer-events-none fixed bottom-2.5 inset-x-0 z-50 px-2.5 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
        >
          <div className="liquid-glass-dock pointer-events-auto relative mx-auto grid w-full max-w-md grid-cols-4 items-center rounded-full p-1.5">
            {/* 流体スライドするガラス水滴インジケータ */}
            <div
              aria-hidden="true"
              className="liquid-glass-slider pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 w-[calc((100%-0.75rem)/4)]"
              style={{
                transform: `translate3d(${
                  (['bookshelf', 'scan', 'shopping', 'settings'] as ActiveTab[]).indexOf(
                    activeTab
                  ) * 100
                }%, 0, 0)`,
              }}
            >
              <div
                key={dropletAnimKey}
                className="liquid-glass-droplet h-full w-full rounded-full"
              />
            </div>

            <button
              type="button"
              onClick={() => switchTab('bookshelf')}
              className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 transition-colors duration-300 active:scale-95 ${
                activeTab === 'bookshelf'
                  ? 'text-mofu-pink-dark'
                  : 'text-mofu-text/70 hover:text-mofu-text'
              }`}
            >
              <BookOpen className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-extrabold leading-none">本棚</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('scan', 'bulk_search')}
              className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 transition-colors duration-300 active:scale-95 ${
                activeTab === 'scan'
                  ? 'text-mofu-pink-dark'
                  : 'text-mofu-text/70 hover:text-mofu-text'
              }`}
            >
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full text-white shadow-sm transition-transform duration-300 ${
                  activeTab === 'scan'
                    ? 'bg-mofu-pink-dark scale-105'
                    : 'bg-mofu-pink'
                }`}
              >
                <Plus className="h-4 w-4 stroke-[2.6]" />
              </span>
              <span className="text-[10px] font-extrabold leading-none">
                登録
              </span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('shopping')}
              className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 transition-colors duration-300 active:scale-95 ${
                activeTab === 'shopping'
                  ? 'text-mofu-pink-dark'
                  : 'text-mofu-text/70 hover:text-mofu-text'
              }`}
            >
              <CalendarHeart className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-extrabold leading-none truncate max-w-full">
                新刊・買物
              </span>
              {missingOrUpcomingCount > 0 && (
                <span className="absolute right-2 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-mofu-pink px-1 text-[9px] font-extrabold text-white shadow-sm">
                  {missingOrUpcomingCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => switchTab('settings')}
              className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1 transition-colors duration-300 active:scale-95 ${
                activeTab === 'settings'
                  ? 'text-mofu-pink-dark'
                  : 'text-mofu-text/70 hover:text-mofu-text'
              }`}
            >
              <Settings className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-extrabold leading-none">設定</span>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}

export default App;
