import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PENDING_RECORDS_STORAGE_KEY,
  SUMMARY_CACHE_STORAGE_KEY,
  PracticeTracker,
  buildDisplayPracticeStats,
  computeElapsedDurationSec,
  formatPracticeDuration,
  getPracticeBusinessDateKey,
} from '../js/practice/practice-tracker.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function createFakeDocument() {
  const elements = {
    'today-practice-time': {
      textContent: '0分',
      title: '',
      removeAttribute(attr) {
        if (attr === 'title') this.title = '';
      },
    },
    'current-streak-days': { textContent: '0日' },
    'taskbar-practice-stats': { textContent: '今日: 0分 | 連続: 0日' },
  };
  return {
    elements,
    getElementById(id) {
      return elements[id] || null;
    },
  };
}

function createFakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    async dispatch(type) {
      const fns = Array.from(listeners.get(type) || []);
      for (const fn of fns) {
        await fn();
      }
    },
  };
}

test('formatPracticeDuration: Sprint 5 確定仕様（1分以上も常に秒まで表示）で境界値を正しくフォーマットする', () => {
  assert.equal(formatPracticeDuration(0), '0秒');
  assert.equal(formatPracticeDuration(-10), '0秒');
  assert.equal(formatPracticeDuration(Number.NaN), '0秒');
  assert.equal(formatPracticeDuration(Number.POSITIVE_INFINITY), '0秒');
  assert.equal(formatPracticeDuration(0.9), '0秒');
  assert.equal(formatPracticeDuration(1), '1秒');
  assert.equal(formatPracticeDuration(45), '45秒');
  assert.equal(formatPracticeDuration(59), '59秒');
  assert.equal(formatPracticeDuration(60), '1分0秒');
  assert.equal(formatPracticeDuration(119), '1分59秒');
  assert.equal(formatPracticeDuration(300), '5分0秒');
  assert.equal(formatPracticeDuration(330), '5分30秒');
  assert.equal(formatPracticeDuration(720), '12分0秒');
  assert.equal(formatPracticeDuration(3599), '59分59秒');
  assert.equal(formatPracticeDuration(3600), '1時間0分0秒');
  assert.equal(formatPracticeDuration(3660), '1時間1分0秒');
  assert.equal(formatPracticeDuration(4815), '1時間20分15秒');
});

test('computeElapsedDurationSec: 1秒未満切り捨て・0秒除外を正確に計算する', () => {
  assert.equal(computeElapsedDurationSec(1000, 1000), 0);
  assert.equal(computeElapsedDurationSec(1000, 1999), 0);
  assert.equal(computeElapsedDurationSec(1000, 2000), 1);
  assert.equal(computeElapsedDurationSec(1000, 2999), 1);
  assert.equal(computeElapsedDurationSec(1000, 66950), 65);
  assert.equal(computeElapsedDurationSec(5000, 3000), 0);
});

test('getPracticeBusinessDateKey: JST 朝4:00 境界で前日／当日を判定する', () => {
  // 2026-12-13 03:59:59 JST -> 前日 2026-12-12
  assert.equal(getPracticeBusinessDateKey('2026-12-13T03:59:59+09:00'), '2026-12-12');
  // 2026-12-13 04:00:00 JST -> 当日 2026-12-13
  assert.equal(getPracticeBusinessDateKey('2026-12-13T04:00:00+09:00'), '2026-12-13');
});

test('buildDisplayPracticeStats: 未送信キューの当日分を楽観加算し、前日キャッシュは無視する', () => {
  const nowMs = Date.parse('2026-12-13T12:00:00+09:00');
  const todayStats = buildDisplayPracticeStats(
    {
      today_date: '2026-12-13',
      today_duration_sec: 120,
      current_streak_days: 3,
    },
    [
      { durationSec: 60, recordedAt: '2026-12-13T11:50:00+09:00' },
      { durationSec: 30, recordedAt: '2026-12-12T20:00:00+09:00' }, // 前日の未送信
    ],
    nowMs
  );
  assert.equal(todayStats.todayDurationSec, 180);
  assert.equal(todayStats.formattedToday, '3分0秒');
  assert.equal(todayStats.streakText, '3日');
  assert.equal(todayStats.taskbarText, '今日: 3分0秒 | 連続: 3日');

  // キャッシュが前日のものなら today_duration_sec は 0 から始める
  const staleStats = buildDisplayPracticeStats(
    {
      today_date: '2026-12-12',
      today_duration_sec: 900,
      current_streak_days: 3,
    },
    [{ durationSec: 45, recordedAt: '2026-12-13T11:55:00+09:00' }],
    nowMs
  );
  assert.equal(staleStats.todayDurationSec, 45);
  assert.equal(staleStats.formattedToday, '45秒');
});

test('PracticeTracker: 1秒未満の停止はキューにも保存せず API も呼ばない', async () => {
  let currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  let apiCalls = 0;
  const storage = createMemoryStorage();
  const doc = createFakeDocument();

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => 'sess-short',
    documentObj: doc,
    windowObj: null,
    api: {
      createPracticeRecord: async () => {
        apiCalls += 1;
        return { ok: true, status: 201 };
      },
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: null }),
    },
  });

  tracker.startSession();
  currentNow += 999;
  const result = await tracker.stopSession();

  assert.equal(result.recorded, false);
  assert.equal(apiCalls, 0);
  assert.equal(tracker.getPendingRecords().length, 0);
  assert.equal(storage.getItem(PENDING_RECORDS_STORAGE_KEY), null);
});

test('PracticeTracker: 停止時に localStorage キューへ積まれ、API 成功時に削除・サマリー＆UI更新される', async () => {
  let currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  const storage = createMemoryStorage();
  const doc = createFakeDocument();
  let queueLenDuringApiCall = -1;
  let sentPayload = null;

  const serverSummary = {
    today_date: '2026-12-13',
    today_duration_sec: 45,
    current_streak_days: 2,
    longest_streak_days: 5,
    total_duration_sec: 1000,
    streak_threshold_sec: 300,
  };

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => 'sess-ok-1',
    documentObj: doc,
    windowObj: null,
    api: {
      createPracticeRecord: async (payload) => {
        // API 呼び出し時点で先に localStorage キューへ保存されていることを検証
        const saved = JSON.parse(storage.getItem(PENDING_RECORDS_STORAGE_KEY) || '[]');
        queueLenDuringApiCall = saved.length;
        sentPayload = payload;
        return {
          ok: true,
          status: 201,
          record: { client_session_id: payload.clientSessionId, duration_sec: payload.durationSec },
          duplicate: false,
          summary: serverSummary,
        };
      },
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: serverSummary }),
    },
  });

  tracker.init();
  tracker.startSession({ sourceType: 'FREE' });
  currentNow += 45800; // 45.8秒 -> 45秒に切り捨て
  const result = await tracker.stopSession({ completed: true });

  assert.equal(result.recorded, true);
  assert.equal(queueLenDuringApiCall, 1);
  assert.equal(sentPayload.clientSessionId, 'sess-ok-1');
  assert.equal(sentPayload.durationSec, 45);
  assert.equal(sentPayload.sourceType, 'FREE');
  assert.equal(sentPayload.completed, true);

  // API 成功後はキューが空になり、サマリーがキャッシュ＆画面へ反映される
  assert.equal(tracker.getPendingRecords().length, 0);
  assert.deepEqual(JSON.parse(storage.getItem(PENDING_RECORDS_STORAGE_KEY)), []);
  assert.equal(
    JSON.parse(storage.getItem(SUMMARY_CACHE_STORAGE_KEY)).today_duration_sec,
    45
  );
  assert.equal(doc.elements['today-practice-time'].textContent, '45秒');
  assert.equal(doc.elements['current-streak-days'].textContent, '2日');
  assert.equal(doc.elements['taskbar-practice-stats'].textContent, '今日: 45秒 | 連続: 2日');
});

test('PracticeTracker: API 失敗（オフライン／401）時にキューへ残り、復帰／再ログオン時の flushPendingRecords() で自動再送され削除される', async () => {
  let currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  const storage = createMemoryStorage();
  const doc = createFakeDocument();
  const win = createFakeWindow();
  let idSeq = 0;
  let mode = 'offline'; // 'offline' -> '401' -> 'ok'
  const sentIds = [];

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => `sess-${++idSeq}`,
    documentObj: doc,
    windowObj: win,
    api: {
      createPracticeRecord: async (payload) => {
        if (mode === 'offline') {
          return { ok: false, status: 0, message: 'offline' };
        }
        if (mode === '401') {
          return { ok: false, status: 401, message: 'unauthorized' };
        }
        sentIds.push(payload.clientSessionId);
        return {
          ok: true,
          status: 201,
          record: { client_session_id: payload.clientSessionId },
          duplicate: false,
          summary: {
            today_date: '2026-12-13',
            today_duration_sec: sentIds.length === 1 ? 30 : 90,
            current_streak_days: 1,
            longest_streak_days: 1,
            total_duration_sec: 90,
            streak_threshold_sec: 300,
          },
        };
      },
      getPracticeSummary: async () => ({
        ok: true,
        status: 200,
        summary: {
          today_date: '2026-12-13',
          today_duration_sec: 90,
          current_streak_days: 1,
          longest_streak_days: 1,
          total_duration_sec: 90,
          streak_threshold_sec: 300,
        },
      }),
    },
  });

  tracker.init();

  // 1回目: オフライン中に 30 秒練習
  tracker.startSession();
  currentNow += 30400;
  await tracker.stopSession();

  assert.equal(tracker.getPendingRecords().length, 1);
  assert.equal(doc.elements['today-practice-time'].textContent, '30秒');

  // 2回目: 401 未認証状態で 60 秒練習
  mode = '401';
  tracker.startSession();
  currentNow += 60200;
  await tracker.stopSession();

  assert.equal(tracker.getPendingRecords().length, 2);
  // 未送信キュー 30 + 60 = 90秒 -> 1分30秒 として楽観表示される
  assert.equal(doc.elements['today-practice-time'].textContent, '1分30秒');

  // 401 中に flush してもキューは保持される
  const failedFlush = await tracker.flushPendingRecords();
  assert.equal(failedFlush.sentCount, 0);
  assert.equal(failedFlush.remainingCount, 2);
  assert.equal(failedFlush.stoppedByError, true);

  // オンライン復帰・ログオン成功後にフラッシュすると 2 件とも送信されキューが空になる
  mode = 'ok';
  const okFlush = await tracker.flushPendingRecords();
  assert.equal(okFlush.sentCount, 2);
  assert.equal(okFlush.remainingCount, 0);
  assert.equal(okFlush.stoppedByError, false);
  assert.deepEqual(sentIds, ['sess-1', 'sess-2']);
  assert.equal(JSON.parse(storage.getItem(PENDING_RECORDS_STORAGE_KEY)).length, 0);
  assert.equal(doc.elements['today-practice-time'].textContent, '1分30秒');
  assert.equal(doc.elements['current-streak-days'].textContent, '1日');

  tracker.destroy();
});

test('PracticeTracker: 再生中のページ離脱（pagehide / beforeunload）で未送信キューへ1回だけ退避し、次回起動・online復帰で再送される', async () => {
  let currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  const storage = createMemoryStorage();
  const win = createFakeWindow();
  const sentIds = [];

  const tracker1 = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => 'sess-unload-1',
    documentObj: createFakeDocument(),
    windowObj: win,
    api: {
      createPracticeRecord: async () => ({ ok: false, status: 0 }),
      getPracticeSummary: async () => ({ ok: false, status: 0 }),
    },
  });

  tracker1.init();
  tracker1.startSession();
  currentNow += 25000;

  // beforeunload と pagehide が連続発火しても二重保存されない
  await win.dispatch('beforeunload');
  await win.dispatch('pagehide');
  tracker1.destroy();

  const persisted = JSON.parse(storage.getItem(PENDING_RECORDS_STORAGE_KEY));
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].clientSessionId, 'sess-unload-1');
  assert.equal(persisted[0].durationSec, 25);
  assert.equal(persisted[0].completed, false);

  // 次回起動をシミュレートし、online イベントで自動再送されることを確認
  const win2 = createFakeWindow();
  const doc2 = createFakeDocument();
  const tracker2 = new PracticeTracker({
    storage,
    now: () => currentNow,
    documentObj: doc2,
    windowObj: win2,
    api: {
      createPracticeRecord: async (payload) => {
        sentIds.push(payload.clientSessionId);
        return {
          ok: true,
          status: 201,
          record: { client_session_id: payload.clientSessionId },
          duplicate: false,
          summary: {
            today_date: '2026-12-13',
            today_duration_sec: 25,
            current_streak_days: 0,
            longest_streak_days: 0,
            total_duration_sec: 25,
            streak_threshold_sec: 300,
          },
        };
      },
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: null }),
    },
  });

  tracker2.init();
  assert.equal(tracker2.getPendingRecords().length, 1);
  assert.equal(doc2.elements['today-practice-time'].textContent, '25秒');

  await win2.dispatch('online');
  assert.deepEqual(sentIds, ['sess-unload-1']);
  assert.equal(tracker2.getPendingRecords().length, 0);
  tracker2.destroy();
});

test('PracticeTracker: 422/409 等のクライアント恒久エラーレコードはキューから破棄し、後続の正常レコードが詰まらず送信される', async () => {
  const currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  const storage = createMemoryStorage();
  const doc = createFakeDocument();
  const attemptedIds = [];

  // 先頭に不正データ(422)・衝突データ(409)、末尾に正常データが入った状態を再現
  storage.setItem(
    PENDING_RECORDS_STORAGE_KEY,
    JSON.stringify([
      {
        clientSessionId: 'bad-422',
        durationSec: 15,
        recordedAt: '2026-12-13T09:50:00.000Z',
        sourceType: 'INVALID',
      },
      {
        clientSessionId: 'conflict-409',
        durationSec: 20,
        recordedAt: '2026-12-13T09:55:00.000Z',
        sourceType: 'FREE',
      },
      {
        clientSessionId: 'good-201',
        durationSec: 60,
        recordedAt: '2026-12-13T09:59:00.000Z',
        sourceType: 'FREE',
      },
    ])
  );

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    documentObj: doc,
    windowObj: null,
    api: {
      createPracticeRecord: async (payload) => {
        attemptedIds.push(payload.clientSessionId);
        if (payload.clientSessionId === 'bad-422') {
          return { ok: false, status: 422, message: 'Validation Error' };
        }
        if (payload.clientSessionId === 'conflict-409') {
          return { ok: false, status: 409, message: 'Conflict' };
        }
        return {
          ok: true,
          status: 201,
          record: { client_session_id: payload.clientSessionId },
          duplicate: false,
          summary: {
            today_date: '2026-12-13',
            today_duration_sec: 60,
            current_streak_days: 0,
            longest_streak_days: 0,
            total_duration_sec: 60,
            streak_threshold_sec: 300,
          },
        };
      },
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: null }),
    },
  });

  tracker.init();
  const result = await tracker.flushPendingRecords();

  assert.deepEqual(attemptedIds, ['bad-422', 'conflict-409', 'good-201']);
  assert.equal(result.sentCount, 1);
  assert.equal(result.droppedCount, 2);
  assert.equal(result.remainingCount, 0);
  assert.equal(result.stoppedByError, false);
  assert.equal(tracker.getPendingRecords().length, 0);
  assert.deepEqual(JSON.parse(storage.getItem(PENDING_RECORDS_STORAGE_KEY)), []);
  assert.equal(doc.elements['today-practice-time'].textContent, '1分0秒');
});

test('PracticeTracker: 同時 flushPendingRecords() の二重呼び出しでも二重送信せず、進行中に追加されたレコードも漏れなく1回ずつ送信する', async () => {
  let currentNow = Date.parse('2026-12-13T10:00:00.000Z');
  const storage = createMemoryStorage();
  const doc = createFakeDocument();
  const sentIds = [];
  let resolveFirstApiCall = null;
  let firstCallStarted = null;
  const firstCallStartedPromise = new Promise((resolve) => {
    firstCallStarted = resolve;
  });
  let idSeq = 0;

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => `concurrent-${++idSeq}`,
    documentObj: doc,
    windowObj: null,
    api: {
      createPracticeRecord: async (payload) => {
        sentIds.push(payload.clientSessionId);
        if (payload.clientSessionId === 'concurrent-1') {
          firstCallStarted();
          await new Promise((resolve) => {
            resolveFirstApiCall = resolve;
          });
        }
        return {
          ok: true,
          status: 201,
          record: { client_session_id: payload.clientSessionId },
          duplicate: false,
          summary: {
            today_date: '2026-12-13',
            today_duration_sec: sentIds.length * 30,
            current_streak_days: 0,
            longest_streak_days: 0,
            total_duration_sec: sentIds.length * 30,
            streak_threshold_sec: 300,
          },
        };
      },
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: null }),
    },
  });

  // 1件目を停止（autoFlush でフラッシュ開始）
  tracker.startSession();
  currentNow += 30000;
  const stop1Promise = tracker.stopSession();
  await firstCallStartedPromise;

  // 1件目が送信完了する前に同時に flushPendingRecords() と 2件目の stopSession() を発火
  const concurrentFlushPromise = tracker.flushPendingRecords();
  tracker.startSession();
  currentNow += 30000;
  const stop2Promise = tracker.stopSession();

  // 1件目の API 応答を解放
  resolveFirstApiCall();

  const [stop1Res, concurrentFlushRes, stop2Res] = await Promise.all([
    stop1Promise,
    concurrentFlushPromise,
    stop2Promise,
  ]);

  // 1件目・2件目ともに重複なしでちょうど1回ずつ送信されていること
  assert.deepEqual(sentIds, ['concurrent-1', 'concurrent-2']);
  assert.equal(tracker.getPendingRecords().length, 0);
  assert.equal(stop1Res.flushResult.sentCount, 2);
  assert.equal(concurrentFlushRes.sentCount, 2);
  assert.equal(stop2Res.flushResult.sentCount, 2);
  assert.equal(doc.elements['today-practice-time'].textContent, '1分0秒');
});

test('PracticeTracker: syncOnAuthenticated はキュー空ならサマリーを取得し、フラッシュで更新済みなら重複取得しない', async () => {
  const storage = createMemoryStorage();
  const doc = createFakeDocument();
  let summaryGetCalls = 0;

  const tracker = new PracticeTracker({
    storage,
    now: () => Date.parse('2026-12-13T10:00:00.000Z'),
    documentObj: doc,
    windowObj: null,
    api: {
      createPracticeRecord: async (payload) => ({
        ok: true,
        status: 201,
        record: { client_session_id: payload.clientSessionId },
        duplicate: false,
        summary: {
          today_date: '2026-12-13',
          today_duration_sec: 300,
          current_streak_days: 4,
          longest_streak_days: 4,
          total_duration_sec: 300,
          streak_threshold_sec: 300,
        },
      }),
      getPracticeSummary: async () => {
        summaryGetCalls += 1;
        return {
          ok: true,
          status: 200,
          summary: {
            today_date: '2026-12-13',
            today_duration_sec: 120,
            current_streak_days: 2,
            longest_streak_days: 5,
            total_duration_sec: 500,
            streak_threshold_sec: 300,
          },
        };
      },
    },
  });

  // キュー空の状態で syncOnAuthenticated -> getPracticeSummary が1回呼ばれる
  await tracker.syncOnAuthenticated();
  assert.equal(summaryGetCalls, 1);
  assert.equal(doc.elements['today-practice-time'].textContent, '2分0秒');
  assert.equal(doc.elements['current-streak-days'].textContent, '2日');

  // キューに1件積んで（autoFlush: false）syncOnAuthenticated -> フラッシュ応答の summary で更新され getPracticeSummary は増えない
  tracker.startSession();
  await tracker.stopSession({ autoFlush: false }); // 0秒なので積まれないことを確認
  storage.setItem(
    PENDING_RECORDS_STORAGE_KEY,
    JSON.stringify([
      {
        clientSessionId: 'sync-1',
        durationSec: 180,
        recordedAt: '2026-12-13T10:00:00.000Z',
        sourceType: 'FREE',
      },
    ])
  );
  const tracker2 = new PracticeTracker({
    storage,
    now: () => Date.parse('2026-12-13T10:00:00.000Z'),
    documentObj: doc,
    windowObj: null,
    api: tracker._api,
  });
  await tracker2.syncOnAuthenticated();
  assert.equal(summaryGetCalls, 1);
  assert.equal(doc.elements['today-practice-time'].textContent, '5分0秒');
  assert.equal(doc.elements['current-streak-days'].textContent, '4日');
});

test('PracticeTracker: subscribe() で状態変化スナップショットを受信でき、unsubscribe で解除できる', async () => {
  let currentNow = Date.parse('2026-12-15T10:00:00.000Z');
  const storage = createMemoryStorage();
  const snapshots = [];

  const tracker = new PracticeTracker({
    storage,
    now: () => currentNow,
    generateId: () => 'sess-sub-1',
    documentObj: null, // document 無し環境でも通知が届くことを確認
    windowObj: null,
    api: {
      createPracticeRecord: async (payload) => ({
        ok: true,
        status: 201,
        record: { client_session_id: payload.clientSessionId },
        duplicate: false,
        summary: {
          today_date: '2026-12-15',
          today_duration_sec: 75,
          current_streak_days: 3,
          longest_streak_days: 6,
          total_duration_sec: 3675,
          streak_threshold_sec: 300,
        },
      }),
      getPracticeSummary: async () => ({ ok: true, status: 200, summary: null }),
    },
  });

  // 壊れたリスナーが混ざっていても他リスナーに悪影響が出ないことも確認
  const unsubBroken = tracker.subscribe(() => {
    throw new Error('listener error');
  });
  const unsub = tracker.subscribe((snapshot) => {
    snapshots.push(snapshot);
  });

  tracker.startSession();
  currentNow += 75000;
  await tracker.stopSession();

  // stopSession() でキュー追加時と API 成功時の2回通知される
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].pendingRecords.length, 1);
  assert.equal(snapshots[0].displayStats.formattedToday, '1分15秒');
  assert.equal(snapshots[1].pendingRecords.length, 0);
  assert.equal(snapshots[1].summary.longest_streak_days, 6);
  assert.equal(snapshots[1].displayStats.formattedToday, '1分15秒');
  assert.equal(snapshots[1].displayStats.streakText, '3日');

  // getSnapshot() が最新状態のコピーを返すこと
  const latest = tracker.getSnapshot();
  assert.equal(latest.summary.total_duration_sec, 3675);
  assert.equal(latest.displayStats.formattedToday, '1分15秒');

  // 購読解除後は通知されない
  unsub();
  unsubBroken();
  tracker.render();
  assert.equal(snapshots.length, 2);
});
