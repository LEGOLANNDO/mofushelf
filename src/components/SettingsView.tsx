import React, { useMemo, useRef, useState } from 'react';
import {
  BellRing,
  ChevronDown,
  ChevronUp,
  Download,
  Lock,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import {
  PhoneNotificationStatus,
  getPhoneNotificationStatus,
  isIosBrowserWithoutHomeScreen,
  requestPhoneNotificationPermission,
  sendDiscordNewReleaseWebhook,
  sendLocalPushNotification,
} from '../services/notificationService';
import { AppSettings, Book, Series } from '../types/manga';

const LAST_BACKUP_KEY = 'mofushelf_last_backup_at_v1';

const NOTIFY_DAY_OPTIONS: { days: number; label: string }[] = [
  { days: 0, label: '当日のみ' },
  { days: 3, label: '3日以内' },
  { days: 7, label: '7日以内' },
  { days: 14, label: '14日以内' },
  { days: 30, label: '30日以内' },
];

interface SettingsViewProps {
  settings: AppSettings;
  seriesList: Series[];
  books: Book[];
  onSaveSettings: (next: AppSettings) => void;
  onImportData: (payload: { series: Series[]; books: Book[] }) => void;
  onResetDemoData: () => void;
  onShowToast: (msg: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  seriesList,
  books,
  onSaveSettings,
  onImportData,
  onResetDemoData,
  onShowToast,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [phoneNotifStatus, setPhoneNotifStatus] =
    useState<PhoneNotificationStatus>(() => getPhoneNotificationStatus());
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_BACKUP_KEY);
    } catch {
      return null;
    }
  });
  const needsIosHomeScreen = isIosBrowserWithoutHomeScreen();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ownedCount = useMemo(
    () => books.filter((b) => b.is_owned).length,
    [books]
  );

  const ownedSeriesCount = useMemo(
    () => seriesList.filter((s) => s.status !== 'wishlist').length,
    [seriesList]
  );

  const wishlistSeriesCount = useMemo(
    () => seriesList.filter((s) => s.status === 'wishlist').length,
    [seriesList]
  );

  const notifyDays =
    typeof draft.releaseNotifyDaysAhead === 'number'
      ? Math.max(0, draft.releaseNotifyDaysAhead)
      : 3;

  const persistPatch = (patch: Partial<AppSettings>, toastMsg?: string) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onSaveSettings(next);
    if (toastMsg) onShowToast(toastMsg);
  };

  const handleExportJson = () => {
    const now = new Date();
    const data = {
      app: 'MofuShelf',
      exported_at: now.toISOString(),
      series: seriesList,
      books,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mofushelf-backup-${now.toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);

    const formatted = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(
      2,
      '0'
    )}/${String(now.getDate()).padStart(2, '0')} ${String(
      now.getHours()
    ).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    setLastBackupAt(formatted);
    try {
      localStorage.setItem(LAST_BACKUP_KEY, formatted);
    } catch {
      // ignore storage errors
    }
    onShowToast('バックアップファイル（JSON）を保存しました！');
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (Array.isArray(parsed.series) && Array.isArray(parsed.books)) {
          onImportData({ series: parsed.series, books: parsed.books });
          onShowToast(
            `${parsed.series.length}作品のバックアップデータを復元しました！`
          );
        } else {
          onShowToast('バックアップファイルの形式が正しくありません。');
        }
      } catch {
        onShowToast('ファイルの読み込みに失敗しました。');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-3.5 max-w-xl mx-auto">
      {/* 1. 新刊通知設定 */}
      <section className="rounded-3xl bg-white p-4 shadow-mofu border border-mofu-pink/15 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl bg-mofu-pink/15 text-mofu-pink-dark">
              <BellRing className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-mofu-text">
                新刊のお知らせ通知
              </h2>
              <p className="text-[11px] text-mofu-muted">
                発売が近い新刊をスマホにお知らせします
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={draft.browserPushEnabled !== false}
            onClick={() =>
              persistPatch(
                { browserPushEnabled: !(draft.browserPushEnabled !== false) },
                draft.browserPushEnabled !== false
                  ? '新刊の自動通知をOFFにしました'
                  : '新刊の自動通知をONにしました'
              )
            }
            className={`min-h-[36px] shrink-0 rounded-full px-3.5 text-xs font-extrabold transition active:scale-95 ${
              draft.browserPushEnabled !== false
                ? 'bg-mofu-mint text-mofu-text shadow-sm'
                : 'bg-mofu-sub text-mofu-muted'
            }`}
          >
            {draft.browserPushEnabled !== false ? 'ON' : 'OFF'}
          </button>
        </div>

        {/* 通知タイミング（何日以内）選択 */}
        <div className="rounded-2xl bg-mofu-sub/75 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-mofu-text">
              通知するタイミング
            </span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-mofu-pink-dark shadow-sm">
              {notifyDays === 0 ? '発売当日のみ' : `発売 ${notifyDays}日以内`}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {NOTIFY_DAY_OPTIONS.map((opt) => {
              const active = notifyDays === opt.days;
              return (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() =>
                    persistPatch(
                      { releaseNotifyDaysAhead: opt.days },
                      `新刊通知のタイミングを「${opt.label}」に変更しました`
                    )
                  }
                  className={`min-h-[34px] rounded-full px-3 py-1 text-[11px] font-extrabold transition active:scale-95 ${
                    active
                      ? 'bg-mofu-pink text-white shadow-sm'
                      : 'bg-white text-mofu-text border border-mofu-pink/15 hover:bg-mofu-pink/10'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] leading-relaxed text-mofu-muted">
            「購読中」かつ通知ONの作品で、
            {notifyDays === 0
              ? '発売当日'
              : `発売日まで${notifyDays}日以内`}
            の新刊があるときにアプリを開くとお知らせします。
          </p>
        </div>

        <button
          type="button"
          onClick={async () => {
            if (phoneNotifStatus === 'granted') {
              const res = await sendLocalPushNotification({
                title: '📚 MofuShelf 新刊テスト通知',
                body: `通知は正常です（現在: ${
                  notifyDays === 0 ? '発売当日のみ' : `発売${notifyDays}日以内`
                }の新刊をお知らせ）`,
              });
              onShowToast(res.message);
              return;
            }
            const res = await requestPhoneNotificationPermission();
            setPhoneNotifStatus(res.status);
            onShowToast(res.message);
          }}
          className="min-h-[44px] w-full inline-flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-pink px-3 text-xs font-extrabold text-white shadow-sm active:scale-[0.98] transition"
        >
          <BellRing className="h-4 w-4 shrink-0" />
          <span>
            {phoneNotifStatus === 'granted'
              ? '通知が届くかテスト送信する'
              : 'スマホ通知を許可する'}
          </span>
        </button>

        {needsIosHomeScreen && phoneNotifStatus !== 'granted' && (
          <p className="rounded-xl bg-mofu-yellow/35 px-3 py-2 text-[11px] leading-relaxed text-mofu-text">
            iPhoneではSafariの「共有 → ホーム画面に追加」から開くと通知を受け取れます。
          </p>
        )}
      </section>

      {/* 2. バックアップと復元 */}
      <section className="rounded-3xl bg-white p-4 shadow-mofu border border-mofu-pink/15 space-y-3">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl bg-mofu-mint/35 text-mofu-mint-dark">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-mofu-text">
              バックアップ・データ引き継ぎ
            </h2>
            <p className="text-[11px] text-mofu-muted">
              現在 {ownedSeriesCount}作品
              {wishlistSeriesCount > 0
                ? `（＋欲しいもの ${wishlistSeriesCount}作品）`
                : ''}
              ・所持 {ownedCount}冊 がこの端末に保存中
            </p>
          </div>
        </div>

        <div className="rounded-2xl bg-mofu-sub/75 px-3 py-2 text-[11px] font-bold text-mofu-muted">
          {lastBackupAt
            ? `前回のバックアップ保存：${lastBackupAt}`
            : '機種変更やキャッシュ消去に備えて、定期的なバックアップ保存がおすすめです。'}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            className="min-h-[46px] flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-sub px-3 text-xs font-extrabold text-mofu-text hover:bg-mofu-pink/15 active:scale-95 transition"
          >
            <Download className="h-4 w-4 shrink-0 text-mofu-pink-dark" />
            <span>バックアップ保存</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[46px] flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-sub px-3 text-xs font-extrabold text-mofu-text hover:bg-mofu-mint/25 active:scale-95 transition"
          >
            <Upload className="h-4 w-4 shrink-0 text-mofu-mint-dark" />
            <span>ファイルから復元</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            onChange={handleImportFile}
            className="hidden"
          />
        </div>
      </section>

      {/* 3. パスコードロック */}
      <section className="rounded-3xl bg-white p-4 shadow-mofu border border-mofu-pink/15 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl bg-mofu-sub text-mofu-pink-dark">
              <Lock className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-mofu-text">
                パスコードロック
              </p>
              <p className="text-[11px] text-mofu-muted">
                アプリを開くときに4桁の暗証番号を求める
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.passcodeEnabled}
            onClick={() =>
              persistPatch(
                { passcodeEnabled: !draft.passcodeEnabled },
                draft.passcodeEnabled
                  ? 'パスコードロックをOFFにしました'
                  : 'パスコードロックをONにしました'
              )
            }
            className={`min-h-[36px] shrink-0 rounded-full px-3.5 text-xs font-extrabold transition active:scale-95 ${
              draft.passcodeEnabled
                ? 'bg-mofu-mint text-mofu-text shadow-sm'
                : 'bg-mofu-sub text-mofu-muted'
            }`}
          >
            {draft.passcodeEnabled ? 'ON' : 'OFF'}
          </button>
        </div>

        {draft.passcodeEnabled && (
          <div className="pt-1">
            <label className="block text-[11px] font-bold text-mofu-muted">
              4桁のパスコード
              <input
                type="text"
                maxLength={4}
                inputMode="numeric"
                value={draft.passcode}
                onChange={(e) =>
                  persistPatch({
                    passcode: e.target.value.replace(/[^0-9]/g, ''),
                  })
                }
                placeholder="1234"
                className="mt-1 h-11 w-full rounded-2xl border border-mofu-pink/25 bg-mofu-bg px-3 text-sm font-mono text-mofu-text focus:border-mofu-pink focus:outline-none"
              />
            </label>
          </div>
        )}
      </section>

      {/* 4. 詳細設定（外部API・Discord連携）※普段は折りたたみ */}
      <section className="rounded-3xl bg-white shadow-mofu border border-mofu-pink/15 overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="flex w-full items-center justify-between gap-2 p-4 text-left hover:bg-mofu-sub/40 transition"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl bg-mofu-sub text-mofu-muted">
              <SlidersHorizontal className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-mofu-text">
                詳細設定（外部連携）
              </p>
              <p className="text-[11px] text-mofu-muted">
                表紙AI・楽天検索・Discord通知を使う場合のみ
              </p>
            </div>
          </div>
          {advancedOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-mofu-muted" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-mofu-muted" />
          )}
        </button>

        {advancedOpen && (
          <div className="border-t border-mofu-sub px-4 pb-4 pt-3 space-y-3">
            <label className="block text-xs font-bold text-mofu-muted">
              Gemini API Key（表紙AI認識を使う場合）
              <input
                type="password"
                value={draft.geminiApiKey}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, geminiApiKey: e.target.value }))
                }
                placeholder="AIzaSy..."
                className="mt-1 h-11 w-full min-w-0 rounded-2xl border border-mofu-pink/25 bg-mofu-bg px-3 text-sm text-mofu-text focus:border-mofu-pink focus:outline-none"
              />
            </label>

            <label className="block text-xs font-bold text-mofu-muted">
              楽天ブックス アプリID（検索精度をさらに上げる場合）
              <input
                type="text"
                value={draft.rakutenAppId}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, rakutenAppId: e.target.value }))
                }
                placeholder="1038..."
                className="mt-1 h-11 w-full min-w-0 rounded-2xl border border-mofu-pink/25 bg-mofu-bg px-3 text-sm text-mofu-text focus:border-mofu-pink focus:outline-none"
              />
            </label>

            <label className="block text-xs font-bold text-mofu-muted">
              Discord Webhook URL（Discordにも新刊通知を送る場合）
              <input
                type="url"
                value={draft.discordWebhookUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    discordWebhookUrl: e.target.value,
                  }))
                }
                placeholder="https://discord.com/api/webhooks/..."
                className="mt-1 h-11 w-full min-w-0 rounded-2xl border border-mofu-pink/25 bg-mofu-bg px-3 text-sm text-mofu-text focus:border-mofu-pink focus:outline-none"
              />
            </label>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  onSaveSettings(draft);
                  onShowToast('外部連携設定を保存しました');
                }}
                className="min-h-[42px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-2xl bg-mofu-pink px-3 text-xs font-extrabold text-white active:scale-95 transition"
              >
                <Save className="h-4 w-4" />
                <span>保存する</span>
              </button>
              {draft.discordWebhookUrl.trim().length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    onSaveSettings(draft);
                    const res = await sendDiscordNewReleaseWebhook({
                      webhookUrl: draft.discordWebhookUrl,
                      upcomingBooks: [],
                    });
                    onShowToast(res.message);
                  }}
                  className="min-h-[42px] shrink-0 inline-flex items-center justify-center gap-1 rounded-2xl bg-[#5865F2] px-3 text-xs font-extrabold text-white active:scale-95 transition"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Discordテスト</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 5. データ初期化（誤タップ防止の2段階確認） */}
      <section className="rounded-3xl bg-white p-4 shadow-mofu border border-mofu-pink/15">
        {confirmReset ? (
          <div className="rounded-2xl border border-mofu-pink/40 bg-mofu-pink/10 p-3.5 space-y-2.5 text-center">
            <p className="text-xs font-extrabold text-mofu-pink-dark">
              本棚の全データ（{seriesList.length}作品）を削除しますか？
            </p>
            <p className="text-[11px] text-mofu-muted">
              この操作は元に戻せません。必要なら先に「バックアップ保存」を行ってください。
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="min-h-[42px] rounded-xl bg-white text-xs font-bold text-mofu-text border border-mofu-sub active:scale-95 transition"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmReset(false);
                  onResetDemoData();
                }}
                className="min-h-[42px] rounded-xl bg-mofu-pink-dark text-xs font-extrabold text-white active:scale-95 transition"
              >
                すべて削除する
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="min-h-[44px] w-full flex items-center justify-center gap-1.5 rounded-2xl border border-mofu-pink/30 bg-mofu-bg px-3 text-xs font-extrabold text-mofu-pink-dark hover:bg-mofu-pink/10 active:scale-95 transition"
          >
            <RotateCcw className="h-4 w-4" />
            <span>本棚データをすべてリセット</span>
          </button>
        )}
      </section>
    </div>
  );
};
