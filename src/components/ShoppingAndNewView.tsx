import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarHeart,
  CalendarPlus,
  Check,
  Copy,
  ExternalLink,
  Heart,
  Loader2,
  Plus,
  RefreshCw,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  OpenBdVolumeMeta,
  fetchUpcomingReleasesForSeries,
  getUpcomingFeedMeta,
} from '../services/bookApi';
import {
  downloadReleaseCalendarIcs,
  getPhoneNotificationStatus,
  sendDiscordNewReleaseWebhook,
  sendLocalPushNotification,
} from '../services/notificationService';
import { Book, Series } from '../types/manga';
import { generatePastelCover } from '../utils/coverGenerator';
import {
  computeDaysUntil,
  formatCountdownLabel,
  getSeriesSummary,
  getTodayIso,
} from '../utils/mangaHelpers';

const SESSION_CHECKED_IDS_KEY = 'mofushelf_release_checked_state_v2';

interface ShoppingAndNewViewProps {
  seriesList: Series[];
  books: Book[];
  rakutenAppId: string;
  discordWebhookUrl: string;
  browserPushEnabled?: boolean;
  releaseNotifyDaysAhead?: number;
  onOpenSettings?: () => void;
  onMarkBookPurchased: (bookId: string) => void;
  onApplyDiscoveredVolumes: (
    seriesId: string,
    totalPublished: number,
    volumesMeta?: OpenBdVolumeMeta[]
  ) => void;
  onAddManualUpcomingRelease?: (
    seriesId: string,
    volumeNumber: number,
    releaseDate: string
  ) => void;
  onBuyWishlistFirstVolume?: (seriesId: string) => void;
  onUpdateSeriesMemo?: (seriesId: string, memo: string) => void;
  onRemoveWishlistSeries?: (seriesId: string) => void;
  onNavigateToAddWishlist?: () => void;
  onShowToast: (msg: string) => void;
}

export const ShoppingAndNewView: React.FC<ShoppingAndNewViewProps> = ({
  seriesList,
  books,
  rakutenAppId,
  discordWebhookUrl,
  browserPushEnabled = true,
  releaseNotifyDaysAhead = 3,
  onOpenSettings,
  onMarkBookPurchased,
  onApplyDiscoveredVolumes,
  onAddManualUpcomingRelease,
  onBuyWishlistFirstVolume,
  onUpdateSeriesMemo,
  onRemoveWishlistSeries,
  onNavigateToAddWishlist,
  onShowToast,
}) => {
  const [subTab, setSubTab] = useState<'upcoming' | 'shopping' | 'wishlist'>(
    'upcoming'
  );
  const [isCheckingApi, setIsCheckingApi] = useState(false);
  const [apiCheckLog, setApiCheckLog] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSeriesId, setManualSeriesId] = useState<string>('');
  const [manualVol, setManualVol] = useState<number>(1);
  const [manualDate, setManualDate] = useState<string>(() => getTodayIso());
  const autoCheckRunningRef = useRef(false);
  const today = getTodayIso();

  const seriesMap = useMemo(() => {
    const map = new Map<string, Series>();
    seriesList.forEach((s) => map.set(s.id, s));
    return map;
  }, [seriesList]);

  const readingSeriesList = useMemo(
    () => seriesList.filter((s) => s.status === 'reading'),
    [seriesList]
  );

  const nonWishlistSeriesList = useMemo(
    () => seriesList.filter((s) => s.status !== 'wishlist'),
    [seriesList]
  );

  const wishlistSeries = useMemo(
    () =>
      seriesList
        .filter((s) => s.status === 'wishlist')
        .map((s) => getSeriesSummary(s, books)),
    [seriesList, books]
  );

  // 手動予定追加フォームの初期選択同期
  useEffect(() => {
    if (!manualOpen) return;
    const defaultSeries =
      seriesMap.get(manualSeriesId) ||
      readingSeriesList[0] ||
      nonWishlistSeriesList[0];
    if (defaultSeries && defaultSeries.id !== manualSeriesId) {
      setManualSeriesId(defaultSeries.id);
      const summary = getSeriesSummary(defaultSeries, books);
      setManualVol(Math.max(1, summary.totalPublished + 1));
    }
  }, [
    manualOpen,
    manualSeriesId,
    readingSeriesList,
    nonWishlistSeriesList,
    seriesMap,
    books,
  ]);

  // 購読中シリーズの発売予定新刊（本日以降すべて）
  const upcomingReleases = useMemo(() => {
    return books
      .filter((b) => {
        const s = seriesMap.get(b.series_id);
        if (!s || s.status !== 'reading') return false;
        return !b.is_owned && Boolean(b.sales_date) && b.sales_date >= today;
      })
      .sort(
        (a, b) =>
          a.sales_date.localeCompare(b.sales_date) ||
          a.volume_number - b.volume_number
      );
  }, [books, seriesMap, today]);

  const { withinWindowReleases, laterReleases } = useMemo(() => {
    const within: Book[] = [];
    const later: Book[] = [];
    upcomingReleases.forEach((b) => {
      const days = computeDaysUntil(b.sales_date);
      if (days >= 0 && days <= releaseNotifyDaysAhead) {
        within.push(b);
      } else {
        later.push(b);
      }
    });
    return { withinWindowReleases: within, laterReleases: later };
  }, [upcomingReleases, releaseNotifyDaysAhead]);

  // 抜け巻＆未所持既刊のお買い物リスト
  const shoppingItems = useMemo(() => {
    const items: { book: Book; series: Series; isMissingGap: boolean }[] = [];

    seriesList.forEach((series) => {
      if (series.status === 'dropped' || series.status === 'wishlist') return;
      const summary = getSeriesSummary(series, books);
      const missingSet = new Set(summary.missingVolumes);

      summary.publishedBooks.forEach((book) => {
        if (!book.is_owned) {
          const isGap = missingSet.has(book.volume_number);
          items.push({ book, series, isMissingGap: isGap });
        }
      });
    });

    return items.sort((a, b) => {
      if (a.isMissingGap !== b.isMissingGap) return a.isMissingGap ? -1 : 1;
      return (
        a.series.title.localeCompare(b.series.title, 'ja') ||
        a.book.volume_number - b.book.volume_number
      );
    });
  }, [seriesList, books]);

  const executeReleaseCheck = async (
    targetSeries: Series[],
    silent = false
  ) => {
    if (targetSeries.length === 0) {
      if (!silent) {
        setApiCheckLog('「購読中」に設定されている作品がありません。');
        onShowToast('新刊チェック対象がありません');
      }
      return;
    }

    setIsCheckingApi(true);
    setApiCheckLog(
      `購読中 ${targetSeries.length}作品の発売予定・最新刊を確認中...`
    );

    try {
      let newlyFoundUpcoming = 0;
      let newlyPublishedCount = 0;
      const foundLabels: string[] = [];
      let checkedDone = 0;

      for (let i = 0; i < targetSeries.length; i += 3) {
        const batch = targetSeries.slice(i, i + 3);
        const batchResults = await Promise.all(
          batch.map(async (s) => {
            try {
              const res = await fetchUpcomingReleasesForSeries(s, rakutenAppId);
              return { series: s, res };
            } catch {
              return { series: s, res: null };
            }
          })
        );

        checkedDone += batch.length;
        if (targetSeries.length > 3 && checkedDone < targetSeries.length) {
          setApiCheckLog(
            `発売予定を確認中... (${checkedDone} / ${targetSeries.length}作品)`
          );
        }

        batchResults.forEach(({ series: s, res }) => {
          if (!res) return;
          if (
            res.latestPublishedTotal > s.total_published ||
            res.upcomingVolumes.length > 0 ||
            res.discoveredVolumes.length > 0
          ) {
            onApplyDiscoveredVolumes(
              s.id,
              res.latestPublishedTotal,
              res.discoveredVolumes
            );
          }

          if (res.latestPublishedTotal > s.total_published) {
            newlyPublishedCount += 1;
            foundLabels.push(`${s.title} ${res.latestPublishedTotal}巻`);
          }
          res.upcomingVolumes.forEach((uv) => {
            newlyFoundUpcoming += 1;
            foundLabels.push(`${s.title} ${uv.volumeNumber}巻 (${uv.salesDate})`);
          });
        });
      }

      // フィード更新日時ごとチェック済みIDを記録（新フィード配信時は自動再照会）
      try {
        const meta = await getUpcomingFeedMeta();
        const feedVer = meta?.generatedAt || today;
        const rawPrev = sessionStorage.getItem(SESSION_CHECKED_IDS_KEY);
        const parsedPrev = rawPrev
          ? (JSON.parse(rawPrev) as { version?: string; ids?: string[] })
          : {};
        const baseIds =
          parsedPrev.version === feedVer && Array.isArray(parsedPrev.ids)
            ? parsedPrev.ids
            : [];
        const merged = Array.from(
          new Set([...baseIds, ...targetSeries.map((s) => s.id)])
        );
        sessionStorage.setItem(
          SESSION_CHECKED_IDS_KEY,
          JSON.stringify({ version: feedVer, ids: merged })
        );
      } catch {
        // ignore storage errors
      }

      if (newlyFoundUpcoming > 0 || newlyPublishedCount > 0) {
        const summaryMsg =
          newlyFoundUpcoming > 0
            ? `発売予定の新刊を ${newlyFoundUpcoming}件 取得しました！`
            : `${newlyPublishedCount}作品の最新刊を反映しました！`;
        setApiCheckLog(
          `${summaryMsg}（${foundLabels.slice(0, 3).join('、')}${
            foundLabels.length > 3 ? ' ほか' : ''
          }）`
        );
        if (!silent) {
          onShowToast(summaryMsg);
        }
        if (
          !silent &&
          browserPushEnabled &&
          getPhoneNotificationStatus() === 'granted'
        ) {
          await sendLocalPushNotification({
            title: '📚 MofuShelf 新刊チェック',
            body: foundLabels.slice(0, 2).join('、'),
          });
        }
      } else {
        setApiCheckLog(
          `確認完了（購読中 ${targetSeries.length}作品）：現時点で未登録の発売予定はありません。`
        );
        if (!silent) {
          onShowToast('新刊チェック完了：最新の状態です');
        }
      }
    } catch {
      setApiCheckLog('新刊の確認中に通信エラーが発生しました。');
    } finally {
      setIsCheckingApi(false);
    }
  };

  // 「新刊・買物」タブ表示時：最新フィードに対して未照会の購読作品があれば自動チェック
  useEffect(() => {
    if (autoCheckRunningRef.current || readingSeriesList.length === 0) return;
    let cancelled = false;

    const runAuto = async () => {
      const meta = await getUpcomingFeedMeta();
      if (cancelled) return;
      const feedVer = meta?.generatedAt || today;

      let checkedIds = new Set<string>();
      try {
        const raw = sessionStorage.getItem(SESSION_CHECKED_IDS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { version?: string; ids?: string[] };
          if (parsed.version === feedVer && Array.isArray(parsed.ids)) {
            checkedIds = new Set(parsed.ids);
          }
        }
      } catch {
        // ignore
      }

      const unchecked = readingSeriesList.filter((s) => !checkedIds.has(s.id));
      if (unchecked.length === 0) return;

      autoCheckRunningRef.current = true;
      await executeReleaseCheck(unchecked, true);
      autoCheckRunningRef.current = false;
    };

    void runAuto();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingSeriesList.map((s) => s.id).join(',')]);

  const handleCopyShoppingList = async () => {
    if (shoppingItems.length === 0) return;
    const grouped = new Map<string, number[]>();
    shoppingItems.forEach(({ series, book }) => {
      const list = grouped.get(series.title) || [];
      list.push(book.volume_number);
      grouped.set(series.title, list);
    });

    const lines = ['【買う漫画リスト】'];
    grouped.forEach((vols, title) => {
      const sorted = [...vols].sort((a, b) => a - b);
      lines.push(`・${title}：${sorted.map((v) => `${v}巻`).join('、')}`);
    });
    const text = lines.join('\n');

    try {
      await navigator.clipboard.writeText(text);
      onShowToast('買うリストをクリップボードにコピーしました！');
    } catch {
      onShowToast('コピーに失敗しました');
    }
  };

  const handleCopyWishlist = async () => {
    if (wishlistSeries.length === 0) return;
    const lines = ['【欲しい漫画リスト】'];
    wishlistSeries.forEach(({ series, totalPublished }) => {
      const memoPart = series.wishlist_memo?.trim()
        ? `（${series.wishlist_memo.trim()}）`
        : '';
      lines.push(`・${series.title}（既刊${totalPublished}巻）${memoPart}`);
    });
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onShowToast('欲しいものリストをクリップボードにコピーしました！');
    } catch {
      onShowToast('コピーに失敗しました');
    }
  };

  const renderStoreLinks = (bookTitle: string) => {
    const encoded = encodeURIComponent(bookTitle);
    return (
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <a
          href={`https://books.rakuten.co.jp/search?sitem=${encoded}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[32px] items-center gap-1 rounded-xl border border-mofu-pink/25 bg-mofu-bg px-2.5 py-1 text-[10px] font-extrabold text-mofu-pink-dark hover:bg-mofu-pink/10 transition"
        >
          <span>楽天ブックス</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
        <a
          href={`https://www.amazon.co.jp/s?k=${encoded}&i=stripbooks`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[32px] items-center gap-1 rounded-xl border border-mofu-mint/40 bg-mofu-bg px-2.5 py-1 text-[10px] font-extrabold text-mofu-text hover:bg-mofu-mint/15 transition"
        >
          <span>Amazon</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      </div>
    );
  };

  const renderUpcomingCard = (book: Book, highlightInWindow: boolean) => {
    const series = seriesMap.get(book.series_id);
    const countdown = formatCountdownLabel(book.sales_date);

    return (
      <div
        key={book.id}
        className={`flex items-center gap-3 rounded-3xl bg-white p-3.5 shadow-mofu border ${
          highlightInWindow
            ? 'border-mofu-pink/45 ring-1 ring-mofu-pink/20'
            : 'border-mofu-pink/15'
        }`}
      >
        <img
          src={book.cover_url}
          alt={book.title}
          onError={(e) => {
            e.currentTarget.src = generatePastelCover(
              series?.title || book.title,
              book.volume_number,
              series?.author,
              series?.accent_color
            );
          }}
          className="h-24 w-16 shrink-0 rounded-xl object-cover shadow-sm"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="rounded-full bg-mofu-yellow px-2.5 py-0.5 text-[11px] font-extrabold text-mofu-text">
              {countdown}
            </span>
            {highlightInWindow && (
              <span className="rounded-full bg-mofu-pink/15 px-2 py-0.5 text-[10px] font-extrabold text-mofu-pink-dark">
                通知対象
              </span>
            )}
            <span className="text-[11px] font-bold text-mofu-muted">
              {book.sales_date}
            </span>
          </div>
          <h3 className="text-sm font-extrabold text-mofu-text line-clamp-2">
            {book.title}
          </h3>
          <p className="truncate text-[11px] text-mofu-muted">
            {series?.author} ／ {series?.publisher}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => onMarkBookPurchased(book.id)}
              className="min-h-[38px] inline-flex items-center gap-1 rounded-xl bg-mofu-pink px-3 py-1.5 text-xs font-extrabold text-white active:scale-95 transition"
            >
              <Check className="h-3.5 w-3.5" />
              <span>購入済みにする</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const res = downloadReleaseCalendarIcs([
                  {
                    title: book.title,
                    releaseDate: book.sales_date,
                    publisher: series?.publisher,
                  },
                ]);
                onShowToast(res.message);
              }}
              className="min-h-[38px] inline-flex items-center gap-1 rounded-xl bg-mofu-mint/35 px-2.5 py-1.5 text-[11px] font-extrabold text-mofu-text active:scale-95 transition"
            >
              <CalendarPlus className="h-3.5 w-3.5 text-mofu-mint-dark" />
              <span>カレンダー追加</span>
            </button>
          </div>
          {renderStoreLinks(book.title)}
        </div>
      </div>
    );
  };

  const notifyLabel =
    releaseNotifyDaysAhead === 0
      ? '発売当日のみ'
      : `発売 ${releaseNotifyDaysAhead}日以内`;

  return (
    <div className="space-y-3 max-w-2xl mx-auto">
      {/* サブタブ切り替え */}
      <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-mofu-sub p-1.5">
        <button
          type="button"
          onClick={() => setSubTab('upcoming')}
          className={`min-h-[44px] flex items-center justify-center gap-1 rounded-xl px-1.5 py-2 text-xs font-extrabold transition ${
            subTab === 'upcoming'
              ? 'bg-white text-mofu-pink-dark shadow-sm'
              : 'text-mofu-muted'
          }`}
        >
          <CalendarHeart className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">新刊 ({upcomingReleases.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('shopping')}
          className={`min-h-[44px] flex items-center justify-center gap-1 rounded-xl px-1.5 py-2 text-xs font-extrabold transition ${
            subTab === 'shopping'
              ? 'bg-white text-mofu-pink-dark shadow-sm'
              : 'text-mofu-muted'
          }`}
        >
          <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">買う ({shoppingItems.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('wishlist')}
          className={`min-h-[44px] flex items-center justify-center gap-1 rounded-xl px-1.5 py-2 text-xs font-extrabold transition ${
            subTab === 'wishlist'
              ? 'bg-white text-mofu-pink-dark shadow-sm'
              : 'text-mofu-muted'
          }`}
        >
          <Heart
            className={`h-3.5 w-3.5 shrink-0 ${
              subTab === 'wishlist' ? 'fill-current' : ''
            }`}
          />
          <span className="truncate">欲しい ({wishlistSeries.length})</span>
        </button>
      </div>

      {subTab === 'upcoming' ? (
        <div className="space-y-2.5">
          {/* アクションバー（通知タイミング＋全作品最新チェック＋カレンダー登録＋手動予定追加） */}
          <div className="rounded-3xl bg-white p-3.5 shadow-mofu border border-mofu-pink/15 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-full bg-mofu-sub px-3 py-1.5 text-[11px] font-extrabold text-mofu-text hover:bg-mofu-pink/15 transition"
              >
                <Bell className="h-3.5 w-3.5 text-mofu-pink-dark" />
                <span>通知タイミング：{notifyLabel}</span>
                <SlidersHorizontal className="h-3 w-3 text-mofu-muted" />
              </button>

              <button
                type="button"
                disabled={isCheckingApi}
                onClick={() => void executeReleaseCheck(readingSeriesList, false)}
                className="min-h-[38px] shrink-0 inline-flex items-center gap-1 rounded-xl bg-mofu-pink px-3 py-1.5 text-[11px] font-extrabold text-white shadow-sm active:scale-95 transition disabled:opacity-60"
              >
                {isCheckingApi ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>最新チェック</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {upcomingReleases.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const res = downloadReleaseCalendarIcs(
                      upcomingReleases.map((b) => ({
                        title: b.title,
                        releaseDate: b.sales_date,
                        publisher: seriesMap.get(b.series_id)?.publisher,
                      }))
                    );
                    onShowToast(res.message);
                  }}
                  className="min-h-[36px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-mofu-mint/30 px-3 py-1.5 text-[11px] font-extrabold text-mofu-text active:scale-95 transition"
                >
                  <CalendarPlus className="h-3.5 w-3.5 shrink-0 text-mofu-mint-dark" />
                  <span>カレンダーへ一括登録</span>
                </button>
              )}

              {nonWishlistSeriesList.length > 0 && onAddManualUpcomingRelease && (
                <button
                  type="button"
                  onClick={() => setManualOpen((v) => !v)}
                  className="min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl bg-mofu-sub px-3 py-1.5 text-[11px] font-extrabold text-mofu-text hover:bg-mofu-pink/15 active:scale-95 transition"
                >
                  {manualOpen ? (
                    <X className="h-3.5 w-3.5" />
                  ) : (
                    <Plus className="h-3.5 w-3.5 text-mofu-pink-dark" />
                  )}
                  <span>{manualOpen ? '閉じる' : '発売予定を手動追加'}</span>
                </button>
              )}

              {upcomingReleases.length > 0 &&
                discordWebhookUrl.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await sendDiscordNewReleaseWebhook({
                        webhookUrl: discordWebhookUrl,
                        upcomingBooks: upcomingReleases.map((b) => ({
                          book: b,
                          series: seriesMap.get(b.series_id),
                        })),
                      });
                      onShowToast(res.message);
                    }}
                    className="min-h-[36px] shrink-0 inline-flex items-center justify-center gap-1 rounded-xl bg-[#5865F2] px-3 py-1.5 text-[11px] font-extrabold text-white active:scale-95 transition"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    <span>Discord送信</span>
                  </button>
                )}
            </div>

            {/* 発売予定の手動登録フォーム */}
            {manualOpen &&
              onAddManualUpcomingRelease &&
              nonWishlistSeriesList.length > 0 && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!manualSeriesId || !manualDate) return;
                  onAddManualUpcomingRelease(manualSeriesId, manualVol, manualDate);
                  setManualOpen(false);
                }}
                className="rounded-2xl bg-mofu-sub/80 p-3 space-y-2 border border-mofu-pink/15"
              >
                <p className="text-[11px] font-extrabold text-mofu-text">
                  出版データベース未掲載の新刊を手動で登録
                </p>
                <select
                  aria-label="対象作品"
                  value={manualSeriesId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setManualSeriesId(id);
                    const s = seriesMap.get(id);
                    if (s) {
                      const summary = getSeriesSummary(s, books);
                      setManualVol(Math.max(1, summary.totalPublished + 1));
                    }
                  }}
                  className="h-10 w-full min-w-0 rounded-xl border border-mofu-pink/20 bg-white px-2.5 text-xs font-bold text-mofu-text focus:border-mofu-pink focus:outline-none"
                >
                  {nonWishlistSeriesList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-12 gap-2">
                  <input
                    type="number"
                    min={1}
                    max={300}
                    aria-label="巻数"
                    value={manualVol}
                    onChange={(e) =>
                      setManualVol(Math.max(1, Number(e.target.value) || 1))
                    }
                    className="col-span-4 h-10 w-full min-w-0 rounded-xl border border-mofu-pink/20 bg-white px-2.5 text-xs font-bold text-mofu-text focus:border-mofu-pink focus:outline-none"
                  />
                  <input
                    type="date"
                    aria-label="発売日"
                    value={manualDate}
                    min={today}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="col-span-8 h-10 w-full min-w-0 rounded-xl border border-mofu-pink/20 bg-white px-2.5 text-xs font-bold text-mofu-text focus:border-mofu-pink focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="min-h-[40px] w-full rounded-xl bg-mofu-pink text-xs font-extrabold text-white active:scale-95 transition"
                >
                  この発売予定を追加する
                </button>
              </form>
            )}

            {apiCheckLog && (
              <p className="rounded-xl bg-mofu-sub px-3 py-2 text-[11px] font-bold text-mofu-text">
                {apiCheckLog}
              </p>
            )}
          </div>

          {upcomingReleases.length === 0 ? (
            <div className="rounded-3xl bg-mofu-sub p-7 text-center space-y-2">
              {isCheckingApi ? (
                <>
                  <Loader2 className="mx-auto h-8 w-8 animate-spin text-mofu-pink" />
                  <p className="text-sm font-extrabold text-mofu-text">
                    出版予定データベースから新刊を探しています...
                  </p>
                </>
              ) : (
                <>
                  <Sparkles className="mx-auto h-8 w-8 text-mofu-mint-dark" />
                  <p className="text-sm font-extrabold text-mofu-text">
                    予定されている新刊はありません
                  </p>
                  <p className="text-xs leading-relaxed text-mofu-muted">
                    「購読中」作品の発売予定を出版データベース（NDL/JPRO）から自動チェックします。
                    未掲載の作品は上の「発売予定を手動追加」からも登録できます。
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {withinWindowReleases.length > 0 && (
                <div className="space-y-2">
                  <p className="px-1 text-xs font-extrabold text-mofu-pink-dark">
                    通知期間内（{notifyLabel}・{withinWindowReleases.length}件）
                  </p>
                  {withinWindowReleases.map((book) =>
                    renderUpcomingCard(book, true)
                  )}
                </div>
              )}

              {laterReleases.length > 0 && (
                <div className="space-y-2">
                  <p className="px-1 text-xs font-extrabold text-mofu-muted">
                    それ以降の発売予定（{laterReleases.length}件）
                  </p>
                  {laterReleases.map((book) => renderUpcomingCard(book, false))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : subTab === 'shopping' ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-mofu-sub/80 px-3.5 py-2.5 text-xs text-mofu-muted">
            <span className="min-w-0 leading-snug">
              抜け巻と未所持の既刊を自動でまとめています。
            </span>
            {shoppingItems.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyShoppingList()}
                className="min-h-[36px] shrink-0 inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-extrabold text-mofu-text shadow-sm active:scale-95 transition"
              >
                <Copy className="h-3.5 w-3.5 text-mofu-pink-dark" />
                <span>リストをコピー</span>
              </button>
            )}
          </div>

          {shoppingItems.length === 0 ? (
            <div className="rounded-3xl bg-mofu-sub p-7 text-center space-y-1.5">
              <Sparkles className="mx-auto h-8 w-8 text-mofu-mint-dark" />
              <p className="text-sm font-extrabold text-mofu-text">
                抜け巻・買い忘れはありません！
              </p>
              <p className="text-xs text-mofu-muted">
                すべての購読中シリーズが最新刊まで揃っています。
              </p>
            </div>
          ) : (
            shoppingItems.map(({ book, series, isMissingGap }) => (
              <div
                key={book.id}
                className={`flex items-center gap-3 rounded-3xl bg-white p-3.5 shadow-mofu border ${
                  isMissingGap
                    ? 'border-mofu-yellow-dark/50 ring-1 ring-mofu-yellow'
                    : 'border-mofu-pink/15'
                }`}
              >
                <img
                  src={book.cover_url}
                  alt={book.title}
                  onError={(e) => {
                    e.currentTarget.src = generatePastelCover(
                      series.title,
                      book.volume_number,
                      series.author,
                      series.accent_color
                    );
                  }}
                  className="h-20 w-14 shrink-0 rounded-xl object-cover shadow-sm"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {isMissingGap ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-mofu-yellow px-2 py-0.5 text-[10px] font-extrabold text-mofu-text">
                        <AlertTriangle className="h-3 w-3 text-mofu-pink-dark" />
                        抜け巻！
                      </span>
                    ) : (
                      <span className="rounded-full bg-mofu-sub px-2 py-0.5 text-[10px] font-bold text-mofu-muted">
                        未所持の既刊
                      </span>
                    )}
                    <span className="text-[10px] text-mofu-muted truncate">
                      {series.publisher}
                    </span>
                  </div>
                  <h3 className="text-xs font-extrabold text-mofu-text line-clamp-2">
                    {book.title}
                  </h3>
                  <button
                    type="button"
                    onClick={() => onMarkBookPurchased(book.id)}
                    className="min-h-[40px] w-full sm:w-auto inline-flex items-center justify-center gap-1 rounded-2xl bg-mofu-mint px-3.5 py-2 text-xs font-extrabold text-mofu-text active:scale-95 transition"
                  >
                    <Check className="h-4 w-4" />
                    <span>購入完了（本棚へ追加）</span>
                  </button>
                  {renderStoreLinks(book.title)}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* 欲しいものアクションバー */}
          <div className="rounded-2xl bg-mofu-sub/80 px-3.5 py-2.5 space-y-2">
            <p className="text-xs leading-snug text-mofu-muted">
              まだ1巻も買っていない気になる作品をストックできます。1巻を買うと自動で本棚へ移ります。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {onNavigateToAddWishlist && (
                <button
                  type="button"
                  onClick={onNavigateToAddWishlist}
                  className="min-h-[36px] inline-flex items-center gap-1 rounded-xl bg-mofu-pink px-3 py-1.5 text-[11px] font-extrabold text-white shadow-sm active:scale-95 transition"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>作品を探す</span>
                </button>
              )}
              {wishlistSeries.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleCopyWishlist()}
                  className="min-h-[36px] inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-extrabold text-mofu-text shadow-sm active:scale-95 transition"
                >
                  <Copy className="h-3.5 w-3.5 text-mofu-pink-dark" />
                  <span>リストをコピー</span>
                </button>
              )}
            </div>
          </div>

          {wishlistSeries.length === 0 ? (
            <div className="rounded-3xl bg-mofu-sub p-7 text-center space-y-3">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-mofu-pink/15 text-mofu-pink-dark">
                <Heart className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-extrabold text-mofu-text">
                  欲しいものリストはまだ空です
                </p>
                <p className="text-xs leading-relaxed text-mofu-muted">
                  気になっている漫画や小説を「登録」から「♡ 欲しいものリストに入れる」で追加すると、本棚や買うリストを散らかさずにメモできます。
                </p>
              </div>
              {onNavigateToAddWishlist && (
                <button
                  type="button"
                  onClick={onNavigateToAddWishlist}
                  className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-pink px-4 py-2 text-xs font-extrabold text-white shadow-sm active:scale-95 transition"
                >
                  <Plus className="h-4 w-4" />
                  <span>作品を探して追加する</span>
                </button>
              )}
            </div>
          ) : (
            wishlistSeries.map(({ series, totalPublished }) => (
              <div
                key={series.id}
                className="flex items-start gap-3 rounded-3xl bg-white p-3.5 shadow-mofu border border-mofu-pink/20"
              >
                <img
                  src={series.cover_url}
                  alt={series.title}
                  onError={(e) => {
                    e.currentTarget.src = generatePastelCover(
                      series.title,
                      1,
                      series.author,
                      series.accent_color
                    );
                  }}
                  className="h-24 w-16 shrink-0 rounded-xl object-cover shadow-sm"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-mofu-pink/15 px-2 py-0.5 text-[10px] font-extrabold text-mofu-pink-dark">
                        <Heart className="h-2.5 w-2.5 fill-current" />
                        欲しい
                      </span>
                      <span className="rounded-full bg-mofu-sub px-2 py-0.5 text-[10px] font-extrabold text-mofu-text">
                        既刊 {totalPublished}巻
                      </span>
                      {series.media_type === 'novel' && (
                        <span className="rounded-full bg-mofu-lavender/90 px-2 py-0.5 text-[9px] font-extrabold text-white">
                          小説
                        </span>
                      )}
                    </div>
                    {onRemoveWishlistSeries && (
                      <button
                        type="button"
                        onClick={() => onRemoveWishlistSeries(series.id)}
                        aria-label={`${series.title}を欲しいものリストから削除`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-mofu-sub text-mofu-muted hover:bg-red-50 hover:text-red-500 active:scale-95 transition"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div>
                    <h3 className="text-sm font-extrabold text-mofu-text line-clamp-2 leading-snug">
                      {series.title}
                    </h3>
                    <p className="truncate text-[11px] text-mofu-muted">
                      {series.author} ／ {series.publisher}
                    </p>
                  </div>

                  {onUpdateSeriesMemo && (
                    <input
                      type="text"
                      value={series.wishlist_memo || ''}
                      onChange={(e) =>
                        onUpdateSeriesMemo(series.id, e.target.value)
                      }
                      placeholder="メモを残す（任意）"
                      aria-label={`${series.title}の欲しいものメモ`}
                      className="h-10 w-full min-w-0 rounded-xl border border-mofu-pink/20 bg-mofu-sub/60 px-3 text-xs font-medium text-mofu-text placeholder:text-mofu-muted/70 focus:border-mofu-pink focus:bg-white focus:outline-none"
                    />
                  )}

                  {onBuyWishlistFirstVolume && (
                    <button
                      type="button"
                      onClick={() => onBuyWishlistFirstVolume(series.id)}
                      className="min-h-[40px] w-full inline-flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-pink px-3.5 py-2 text-xs font-extrabold text-white shadow-sm active:scale-[0.98] transition"
                    >
                      <Check className="h-4 w-4 shrink-0" />
                      <span>1巻を購入（本棚へ）</span>
                    </button>
                  )}

                  {renderStoreLinks(`${series.title} 1巻`)}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
