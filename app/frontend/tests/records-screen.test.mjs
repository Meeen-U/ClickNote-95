import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MIN_CALENDAR_YEAR,
  MAX_CALENDAR_YEAR,
  RecordsScreenController,
  buildMonthlyCalendarCells,
  buildRecordsStatsView,
  formatDayStreakStatus,
  getHeatmapLevel,
  mergeDailyWithPendingRecords,
  shiftCalendarMonth,
} from '../js/ui/records-screen.js';

/**
 * Node.js 上で RecordsScreenController の DOM 描画・イベントを検証するための軽量モック Document。
 */
function createFakeElement(tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const classSet = new Set();

  const el = {
    tagName: tagName.toUpperCase(),
    textContent: '',
    hidden: false,
    disabled: false,
    title: '',
    dataset: {},
    children: [],
    get className() {
      return Array.from(classSet).join(' ');
    },
    set className(val) {
      classSet.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classSet.add(c));
    },
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classSet.has(name)) {
            classSet.delete(name);
            return false;
          }
          classSet.add(name);
          return true;
        }
        if (force) {
          classSet.add(name);
          return true;
        }
        classSet.delete(name);
        return false;
      },
      contains(name) {
        return classSet.has(name);
      },
    },
    set innerHTML(val) {
      if (val === '') {
        this.children = [];
      }
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of Array.from(listeners.get(type) || [])) {
        fn(event);
      }
    },
  };
  return el;
}

function createFakeRecordsDocument() {
  const ids = [
    'records-current-streak',
    'records-longest-streak',
    'records-total-time',
    'records-today-time',
    'btn-heatmap-prev',
    'btn-heatmap-next',
    'btn-heatmap-today',
    'heatmap-month-label',
    'heatmap-grid',
    'heatmap-status',
    'heatmap-detail-date',
    'heatmap-detail-duration',
    'heatmap-detail-streak',
  ];
  const elements = {};
  for (const id of ids) {
    elements[id] = createFakeElement(id.startsWith('btn-') ? 'button' : 'div');
  }

  return {
    elements,
    getElementById(id) {
      return elements[id] || null;
    },
    createElement(tag) {
      return createFakeElement(tag);
    },
  };
}

describe('records-screen 純粋ロジック', () => {
  test('getHeatmapLevel: 5段階の濃淡境界値（0, 1, 299, 300, 899, 900, 1799, 1800）を正確に判定する', () => {
    assert.equal(getHeatmapLevel(-5), 0);
    assert.equal(getHeatmapLevel(Number.NaN), 0);
    assert.equal(getHeatmapLevel(0), 0);
    assert.equal(getHeatmapLevel(1), 1);
    assert.equal(getHeatmapLevel(299), 1);
    assert.equal(getHeatmapLevel(300), 2);
    assert.equal(getHeatmapLevel(899), 2);
    assert.equal(getHeatmapLevel(900), 3);
    assert.equal(getHeatmapLevel(1799), 3);
    assert.equal(getHeatmapLevel(1800), 4);
    assert.equal(getHeatmapLevel(7200), 4);
  });

  test('shiftCalendarMonth: 年跨ぎ（12月↔1月）と許容年範囲（2000〜2100）クランプが正確に動作する', () => {
    assert.deepEqual(shiftCalendarMonth(2026, 1, -1), { year: 2025, month: 12 });
    assert.deepEqual(shiftCalendarMonth(2026, 12, 1), { year: 2027, month: 1 });
    assert.deepEqual(shiftCalendarMonth(2026, 6, 0), { year: 2026, month: 6 });

    // 下限・上限クランプ
    assert.deepEqual(shiftCalendarMonth(MIN_CALENDAR_YEAR, 1, -1), { year: MIN_CALENDAR_YEAR, month: 1 });
    assert.deepEqual(shiftCalendarMonth(MAX_CALENDAR_YEAR, 12, 1), { year: MAX_CALENDAR_YEAR, month: 12 });
  });

  test('buildMonthlyCalendarCells: 曜日オフセット・月末日数（平年2月/閏年2月/31日）・当日フラグを正確に生成する', () => {
    // 2026年12月: 1日は火曜日（offset 2）、31日まで
    const decMap = new Map([
      ['2026-12-01', 120],
      ['2026-12-15', 930],
    ]);
    const decCells = buildMonthlyCalendarCells(2026, 12, decMap, '2026-12-15');
    assert.equal(decCells.length % 7, 0);
    assert.equal(decCells[0].isEmpty, true); // 日
    assert.equal(decCells[1].isEmpty, true); // 月
    assert.equal(decCells[2].isEmpty, false); // 火: 12/1
    assert.equal(decCells[2].dateKey, '2026-12-01');
    assert.equal(decCells[2].dayOfMonth, 1);
    assert.equal(decCells[2].level, 1);
    assert.equal(decCells[2].streakQualified, false);

    const dec15 = decCells.find((c) => !c.isEmpty && c.dateKey === '2026-12-15');
    assert.equal(dec15.isToday, true);
    assert.equal(dec15.durationSec, 930);
    assert.equal(dec15.level, 3);
    assert.equal(dec15.streakQualified, true);

    const decDayCells = decCells.filter((c) => !c.isEmpty);
    assert.equal(decDayCells.length, 31);

    // 平年2月（2026年2月: 28日、1日は日曜なので余白0）
    const feb2026 = buildMonthlyCalendarCells(2026, 2, new Map());
    assert.equal(feb2026[0].isEmpty, false);
    assert.equal(feb2026.filter((c) => !c.isEmpty).length, 28);
    assert.equal(feb2026.length, 28);

    // 閏年2月（2024年2月: 29日）
    const feb2024 = buildMonthlyCalendarCells(2024, 2, new Map());
    assert.equal(feb2024.filter((c) => !c.isEmpty).length, 29);
  });

  test('mergeDailyWithPendingRecords: JST 朝4:00 基準で該当月の未送信キュー記録を合算し別月は除外する', () => {
    const apiDays = [
      { date: '2026-12-14', duration_sec: 200 },
      { date: '2026-12-15', duration_sec: 100 },
    ];
    const pending = [
      // 2026-12-15 03:30 JST -> 朝4:00前なので 2026-12-14 に加算される
      { durationSec: 150, recordedAt: '2026-12-15T03:30:00+09:00' },
      // 2026-12-15 04:00 JST -> 当日 2026-12-15 に加算される
      { durationSec: 250, recordedAt: '2026-12-15T04:00:00+09:00' },
      // 別月（2026-11-30）は 2026年12月マップへ混ぜない
      { durationSec: 600, recordedAt: '2026-11-30T12:00:00+09:00' },
    ];

    const merged = mergeDailyWithPendingRecords(apiDays, pending, 2026, 12);
    assert.equal(merged.get('2026-12-14'), 350);
    assert.equal(merged.get('2026-12-15'), 350);
    assert.equal(merged.has('2026-11-30'), false);
  });

  test('buildRecordsStatsView / formatDayStreakStatus: 累計時間の未送信合算と連続記録判定文言を生成する', () => {
    const stats = buildRecordsStatsView({
      summary: {
        current_streak_days: 4,
        longest_streak_days: 9,
        total_duration_sec: 3600,
      },
      pendingRecords: [{ durationSec: 95 }],
      displayStats: {
        currentStreakDays: 4,
        formattedToday: '5分35秒',
      },
    });
    assert.equal(stats.currentStreakText, '4日');
    assert.equal(stats.longestStreakText, '9日');
    assert.equal(stats.totalDurationText, '1時間1分35秒');
    assert.equal(stats.todayDurationText, '5分35秒');

    assert.match(formatDayStreakStatus(0), /練習記録なし/);
    assert.match(formatDayStreakStatus(120), /未達.*3分0秒/);
    assert.match(formatDayStreakStatus(300), /達成/);
  });
});

describe('RecordsScreenController DOM・非同期連携', () => {
  test('月別取得・セル選択・未送信合算・オフライン時フォールバック表示が正しく動作する', async () => {
    const doc = createFakeRecordsDocument();
    let listeners = [];
    const fakeTracker = {
      getSnapshot() {
        return {
          summary: {
            today_date: '2026-12-15',
            today_duration_sec: 300,
            current_streak_days: 3,
            longest_streak_days: 7,
            total_duration_sec: 7200,
          },
          pendingRecords: [
            { durationSec: 30, recordedAt: '2026-12-15T12:00:00+09:00' },
          ],
          displayStats: {
            currentStreakDays: 3,
            formattedToday: '5分30秒',
          },
        };
      },
      getPendingRecords() {
        return [{ durationSec: 30, recordedAt: '2026-12-15T12:00:00+09:00' }];
      },
      subscribe(fn) {
        listeners.push(fn);
        return () => {
          listeners = listeners.filter((item) => item !== fn);
        };
      },
    };

    let apiMode = 'ok';
    const controller = new RecordsScreenController({
      practiceTracker: fakeTracker,
      documentObj: doc,
      now: () => Date.parse('2026-12-15T12:00:00+09:00'),
      api: {
        async getMonthlyPracticeDaily({ year, month }) {
          if (apiMode === 'offline') {
            return { ok: false, status: 0, message: 'offline' };
          }
          return {
            ok: true,
            status: 200,
            daily: {
              year,
              month,
              today_date: '2026-12-15',
              streak_threshold_sec: 300,
              days: [
                { date: '2026-12-10', duration_sec: 1850, streak_qualified: true },
                { date: '2026-12-15', duration_sec: 300, streak_qualified: true },
              ],
            },
          };
        },
      },
    });

    controller.init();
    await controller.loadMonth(2026, 12);

    // 統計カードの表示確認
    assert.equal(doc.elements['records-current-streak'].textContent, '3日');
    assert.equal(doc.elements['records-longest-streak'].textContent, '7日');
    assert.equal(doc.elements['records-total-time'].textContent, '2時間0分30秒');
    assert.equal(doc.elements['records-today-time'].textContent, '5分30秒');
    assert.equal(doc.elements['heatmap-month-label'].textContent, '2026年12月');

    // 当日（2026-12-15）は API 300秒 + 未送信 30秒 = 330秒（5分30秒）で詳細欄に初期表示される
    assert.equal(doc.elements['heatmap-detail-date'].textContent, '2026-12-15（今日）');
    assert.equal(doc.elements['heatmap-detail-duration'].textContent, '5分30秒');

    // 12/10 セルをクリックして詳細欄が切り替わることを確認
    const cellDec10 = doc.elements['heatmap-grid'].children.find(
      (c) => c.dataset?.dateKey === '2026-12-10'
    );
    assert.ok(cellDec10);
    assert.equal(cellDec10.classList.contains('is-level-4'), true);
    doc.elements['heatmap-grid'].dispatch('click', { target: cellDec10 });
    assert.equal(doc.elements['heatmap-detail-date'].textContent, '2026-12-10');
    assert.equal(doc.elements['heatmap-detail-duration'].textContent, '30分50秒');

    // オフライン失敗時も画面が壊れず状態メッセージ＋未送信キュー分を表示する
    apiMode = 'offline';
    await controller.loadMonth(2026, 12);
    assert.equal(doc.elements['heatmap-status'].hidden, false);
    assert.match(doc.elements['heatmap-status'].textContent, /オフライン/);
    assert.equal(doc.elements['heatmap-detail-duration'].textContent, '30秒');

    controller.destroy();
  });

  test('前月／次月連打時のレースコンディション抑止: 遅れて返った古い月の応答で新しい月を上書きしない', async () => {
    const doc = createFakeRecordsDocument();
    const resolvers = new Map();

    const controller = new RecordsScreenController({
      practiceTracker: null,
      documentObj: doc,
      now: () => Date.parse('2026-12-15T12:00:00+09:00'),
      api: {
        getMonthlyPracticeDaily({ year, month }) {
          return new Promise((resolve) => {
            resolvers.set(`${year}-${month}`, resolve);
          });
        },
      },
    });

    controller.init();

    // 11月を要求 → 完了前に 10月を要求
    const novPromise = controller.loadMonth(2026, 11);
    const octPromise = controller.loadMonth(2026, 10);

    // 先に新しい 10月が返る
    resolvers.get('2026-10')({
      ok: true,
      status: 200,
      daily: {
        year: 2026,
        month: 10,
        today_date: '2026-12-15',
        streak_threshold_sec: 300,
        days: [{ date: '2026-10-01', duration_sec: 600, streak_qualified: true }],
      },
    });
    const octRes = await octPromise;
    assert.equal(octRes.stale, false);
    assert.equal(doc.elements['heatmap-month-label'].textContent, '2026年10月');
    assert.equal(doc.elements['heatmap-detail-duration'].textContent, '10分0秒');

    // 遅れて古い 11月が返っても破棄され、10月の表示が維持される
    resolvers.get('2026-11')({
      ok: true,
      status: 200,
      daily: {
        year: 2026,
        month: 11,
        today_date: '2026-12-15',
        streak_threshold_sec: 300,
        days: [{ date: '2026-11-01', duration_sec: 9999, streak_qualified: true }],
      },
    });
    const novRes = await novPromise;
    assert.equal(novRes.stale, true);
    assert.equal(doc.elements['heatmap-month-label'].textContent, '2026年10月');
    assert.equal(doc.elements['heatmap-detail-duration'].textContent, '10分0秒');

    controller.destroy();
  });
});
