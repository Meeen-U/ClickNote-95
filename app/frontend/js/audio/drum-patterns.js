/**
 * ClickNote 95 全40種ドラムリズムパターン定義モジュール
 *
 * 外部音声ファイルを使わず、Web Audio API ドラム合成エンジンへ渡す
 * 1拍単位のヒット定義（offset / instrument / velocity）およびフィルイン生成を
 * 純粋関数と不変データで提供する。
 *
 * - パターン番号 #1〜#40・原文表記（8shufle, 16shufle, R'nR 等）・TimSig は
 *   docs/sprint-6-decisions.md の確定一覧を厳密に維持する。
 * - 各小節 1 拍目表（beat === 1 && offset === 0）のヒットには
 *   `isDownbeatAnchor: true` を付与し、揺らぎ処理時のタイミング固定アンカーとする。
 */

export const DEFAULT_DRUM_PATTERN_ID = '8beat_1';

export const DRUM_INSTRUMENTS = Object.freeze([
  'kick',
  'snare',
  'ghostSnare',
  'rim',
  'closedHat',
  'openHat',
  'pedalHat',
  'ride',
  'crash',
  'tomHigh',
  'tomMid',
  'tomLow',
  'metroHigh',
  'metroLow',
]);

// 3連・シャッフル系で使う正確な拍内オフセット
const T1 = 1 / 3;
const T2 = 2 / 3;
const S16_2 = 1 / 3;
const S16_3 = 0.5;
const S16_4 = 5 / 6;

/**
 * 1ヒット定義を生成して凍結する内部ヘルパー。
 * @param {number} offset 拍内位置（0 <= offset < 1）
 * @param {string} instrument DRUM_INSTRUMENTS のいずれか
 * @param {number} velocity 強さ（0.0〜1.0）
 * @returns {Readonly<{ offset: number, instrument: string, velocity: number }>}
 */
function hit(offset, instrument, velocity) {
  return Object.freeze({ offset, instrument, velocity });
}

/**
 * 拍ごとのヒット配列マップを深く凍結する内部ヘルパー。
 * @param {Record<number, Array<Readonly<{ offset: number, instrument: string, velocity: number }>>>} beatMap
 */
function freezeBeats(beatMap) {
  const frozen = {};
  for (const [beatKey, hits] of Object.entries(beatMap)) {
    frozen[beatKey] = Object.freeze(hits.slice().sort((a, b) => a.offset - b.offset));
  }
  return Object.freeze(frozen);
}

/**
 * パターンオブジェクトを統一フォーマットで構築・凍結する内部ヘルパー。
 */
function definePattern({ number, id, timeSignature, supportsFill = true, feel, fillStyle, beats }) {
  const timeSigLabel = timeSignature ?? '-';
  const numLabel = String(number).padStart(2, '0');
  return Object.freeze({
    number,
    id,
    name: id,
    timeSignature,
    timeSigLabel,
    label: `${numLabel}: ${id} (${timeSigLabel})`,
    supportsFill,
    feel,
    fillStyle,
    beats: freezeBeats(beats),
  });
}

// ---------------------------------------------------------------------------
// 共通のハイハット／ライド刻みビルダー（可読性・保守性のため）
// ---------------------------------------------------------------------------

function eighthHats(downVel = 0.72, upVel = 0.52, upInst = 'closedHat') {
  return [hit(0, 'closedHat', downVel), hit(0.5, upInst, upVel)];
}

function sixteenthHats(v0 = 0.72, v1 = 0.38, v2 = 0.56, v3 = 0.36, lastInst = 'closedHat') {
  return [
    hit(0, 'closedHat', v0),
    hit(0.25, 'closedHat', v1),
    hit(0.5, 'closedHat', v2),
    hit(0.75, lastInst, v3),
  ];
}

function eighthRides(downVel = 0.74, upVel = 0.54) {
  return [hit(0, 'ride', downVel), hit(0.5, 'ride', upVel)];
}

function shuffleHats(downVel = 0.72, upVel = 0.52, inst = 'closedHat') {
  return [hit(0, inst, downVel), hit(T2, inst, upVel)];
}

function tripletHits(inst, v0 = 0.72, v1 = 0.44, v2 = 0.54) {
  return [hit(0, inst, v0), hit(T1, inst, v1), hit(T2, inst, v2)];
}

function shuffle16Hats(v0 = 0.7, v1 = 0.38, v2 = 0.56, v3 = 0.42, lastInst = 'closedHat') {
  return [
    hit(0, 'closedHat', v0),
    hit(S16_2, 'closedHat', v1),
    hit(S16_3, 'closedHat', v2),
    hit(S16_4, lastInst, v3),
  ];
}

// ---------------------------------------------------------------------------
// 全40種リズムパターン定義（docs/sprint-6-decisions.md 確定順）
// ---------------------------------------------------------------------------

export const DRUM_PATTERNS = Object.freeze([
  // #1 8beat_1 (4/4): 基本8ビート（1・3拍キック、2・4拍スネア、8分ハット）
  definePattern({
    number: 1,
    id: '8beat_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.92), ...eighthHats(0.72, 0.5)],
      2: [hit(0, 'snare', 0.88), ...eighthHats(0.68, 0.48)],
      3: [hit(0, 'kick', 0.88), ...eighthHats(0.7, 0.5)],
      4: [hit(0, 'snare', 0.9), ...eighthHats(0.68, 0.52)],
    },
  }),

  // #2 8beat_2 (4/4): 3拍表裏ダブルキック（ドン・タン・ドド・タン）
  definePattern({
    number: 2,
    id: '8beat_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.94), ...eighthHats(0.72, 0.5)],
      2: [hit(0, 'snare', 0.88), ...eighthHats(0.68, 0.48)],
      3: [hit(0, 'kick', 0.88), hit(0.5, 'kick', 0.76), ...eighthHats(0.7, 0.5)],
      4: [hit(0, 'snare', 0.9), ...eighthHats(0.68, 0.56)],
    },
  }),

  // #3 8beat_3 (4/4): 2拍裏・3拍裏シンコペーションキック＋4拍裏オープンハット
  definePattern({
    number: 3,
    id: '8beat_3',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.94), ...eighthHats(0.72, 0.5)],
      2: [hit(0, 'snare', 0.88), hit(0.5, 'kick', 0.74), ...eighthHats(0.68, 0.5)],
      3: [hit(0.5, 'kick', 0.82), ...eighthHats(0.7, 0.5)],
      4: [hit(0, 'snare', 0.9), ...eighthHats(0.68, 0.66, 'openHat')],
    },
  }),

  // #4 8shufle (4/4): 8分シャッフル（原文スペル維持）
  definePattern({
    number: 4,
    id: '8shufle',
    timeSignature: '4/4',
    feel: 'shuffle',
    fillStyle: 'shuffle',
    beats: {
      1: [hit(0, 'kick', 0.92), ...shuffleHats(0.74, 0.54)],
      2: [hit(0, 'snare', 0.86), ...shuffleHats(0.68, 0.5)],
      3: [hit(0, 'kick', 0.86), hit(T2, 'kick', 0.7), ...shuffleHats(0.72, 0.54)],
      4: [hit(0, 'snare', 0.88), hit(T2, 'ghostSnare', 0.34), ...shuffleHats(0.68, 0.56)],
    },
  }),

  // #5 16beat_1 (4/4): 16ビート基本（16分ハット＋3拍表裏キック）
  definePattern({
    number: 5,
    id: '16beat_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight16',
    beats: {
      1: [hit(0, 'kick', 0.92), ...sixteenthHats(0.72, 0.36, 0.56, 0.34)],
      2: [hit(0, 'snare', 0.88), hit(0.75, 'kick', 0.72), ...sixteenthHats(0.68, 0.36, 0.54, 0.36)],
      3: [hit(0, 'kick', 0.86), hit(0.5, 'kick', 0.76), ...sixteenthHats(0.7, 0.36, 0.56, 0.34)],
      4: [hit(0, 'snare', 0.9), ...sixteenthHats(0.68, 0.36, 0.54, 0.4)],
    },
  }),

  // #6 16beat_2 (4/4): 16ビート2（シンコペーションキック＆ゴーストスネア＆4拍裏オープン）
  definePattern({
    number: 6,
    id: '16beat_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight16',
    beats: {
      1: [hit(0, 'kick', 0.94), hit(0.75, 'kick', 0.72), ...sixteenthHats(0.72, 0.36, 0.56, 0.36)],
      2: [hit(0, 'snare', 0.88), hit(0.75, 'ghostSnare', 0.34), ...sixteenthHats(0.68, 0.34, 0.54, 0.36)],
      3: [hit(0.25, 'ghostSnare', 0.3), hit(0.5, 'kick', 0.84), ...sixteenthHats(0.7, 0.36, 0.58, 0.36)],
      4: [hit(0, 'snare', 0.9), ...sixteenthHats(0.68, 0.36, 0.54, 0.62, 'openHat')],
    },
  }),

  // #7 16shufle (4/4): 16分シャッフル（原文スペル維持、跳ねた16分＋ゴースト）
  definePattern({
    number: 7,
    id: '16shufle',
    timeSignature: '4/4',
    feel: 'shuffle',
    fillStyle: 'shuffle',
    beats: {
      1: [hit(0, 'kick', 0.92), hit(S16_4, 'kick', 0.7), ...shuffle16Hats(0.72, 0.38, 0.56, 0.42)],
      2: [hit(0, 'snare', 0.88), hit(S16_4, 'ghostSnare', 0.34), ...shuffle16Hats(0.68, 0.36, 0.54, 0.4)],
      3: [hit(0, 'kick', 0.84), hit(S16_3, 'kick', 0.74), ...shuffle16Hats(0.7, 0.38, 0.56, 0.42)],
      4: [hit(0, 'snare', 0.9), hit(S16_2, 'ghostSnare', 0.32), ...shuffle16Hats(0.68, 0.38, 0.54, 0.56, 'openHat')],
    },
  }),

  // #8 ROCK (4/4): 力強いロック8ビート（強めハット＋ドライブキック）
  definePattern({
    number: 8,
    id: 'ROCK',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'rock',
    beats: {
      1: [hit(0, 'kick', 0.98), hit(0, 'openHat', 0.62), hit(0.5, 'closedHat', 0.66)],
      2: [hit(0, 'snare', 0.96), ...eighthHats(0.76, 0.62)],
      3: [hit(0, 'kick', 0.94), hit(0.5, 'kick', 0.84), ...eighthHats(0.76, 0.64)],
      4: [hit(0, 'snare', 0.98), hit(0.5, 'kick', 0.76), hit(0, 'closedHat', 0.74), hit(0.5, 'openHat', 0.68)],
    },
  }),

  // #9 HARD (4/4): ハードロック（ライド主体8分＋重厚2・4拍スネア）
  definePattern({
    number: 9,
    id: 'HARD',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'rock',
    beats: {
      1: [hit(0, 'kick', 1.0), hit(0.5, 'kick', 0.8), ...eighthRides(0.8, 0.62)],
      2: [hit(0, 'snare', 0.98), ...eighthRides(0.74, 0.6)],
      3: [hit(0, 'kick', 0.94), hit(0.5, 'kick', 0.86), ...eighthRides(0.78, 0.62)],
      4: [hit(0, 'snare', 1.0), hit(0.75, 'tomLow', 0.62), ...eighthRides(0.76, 0.64)],
    },
  }),

  // #10 METAL_1 (4/4): メタル1（タイトな16分キック装飾＋ライド刻み）
  definePattern({
    number: 10,
    id: 'METAL_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'metal',
    beats: {
      1: [hit(0, 'kick', 1.0), hit(0.25, 'kick', 0.82), ...eighthRides(0.82, 0.64)],
      2: [hit(0, 'snare', 1.0), hit(0.75, 'kick', 0.82), ...eighthRides(0.76, 0.64)],
      3: [hit(0, 'kick', 0.96), hit(0.5, 'kick', 0.86), ...eighthRides(0.8, 0.64)],
      4: [hit(0, 'snare', 1.0), hit(0.5, 'kick', 0.8), hit(0, 'ride', 0.78), hit(0.5, 'openHat', 0.7)],
    },
  }),

  // #11 METAL_2 (4/4): メタル2（ツーバス16分連打キック＋ライド＋強力スネア）
  definePattern({
    number: 11,
    id: 'METAL_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'metal',
    beats: {
      1: [
        hit(0, 'kick', 0.98), hit(0.25, 'kick', 0.8), hit(0.5, 'kick', 0.88), hit(0.75, 'kick', 0.78),
        ...eighthRides(0.82, 0.64),
      ],
      2: [
        hit(0, 'kick', 0.9), hit(0.25, 'kick', 0.78), hit(0.5, 'kick', 0.86), hit(0.75, 'kick', 0.78),
        hit(0, 'snare', 1.0),
        ...eighthRides(0.76, 0.62),
      ],
      3: [
        hit(0, 'kick', 0.96), hit(0.25, 'kick', 0.8), hit(0.5, 'kick', 0.88), hit(0.75, 'kick', 0.78),
        ...eighthRides(0.82, 0.64),
      ],
      4: [
        hit(0, 'kick', 0.9), hit(0.25, 'kick', 0.78), hit(0.5, 'kick', 0.86), hit(0.75, 'kick', 0.8),
        hit(0, 'snare', 1.0),
        ...eighthRides(0.78, 0.66),
      ],
    },
  }),

  // #12 THRASH (4/4): スラッシュメタル（疾走2ビート／スカンクビート＋オープンハット）
  definePattern({
    number: 12,
    id: 'THRASH',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'metal',
    beats: {
      1: [hit(0, 'kick', 1.0), hit(0.5, 'snare', 0.96), hit(0, 'openHat', 0.74), hit(0.5, 'openHat', 0.68)],
      2: [hit(0, 'kick', 0.94), hit(0.5, 'snare', 0.98), hit(0, 'openHat', 0.72), hit(0.5, 'openHat', 0.68)],
      3: [hit(0, 'kick', 0.98), hit(0.5, 'snare', 0.96), hit(0, 'openHat', 0.74), hit(0.5, 'openHat', 0.68)],
      4: [hit(0, 'kick', 0.94), hit(0.25, 'kick', 0.8), hit(0.5, 'snare', 1.0), hit(0, 'openHat', 0.74), hit(0.5, 'openHat', 0.72)],
    },
  }),

  // #13 PUNK (4/4): パンク（疾走8ビート＋オープンハット連打＋2拍裏＆3拍表裏キック）
  definePattern({
    number: 13,
    id: 'PUNK',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'rock',
    beats: {
      1: [hit(0, 'kick', 0.98), hit(0, 'openHat', 0.74), hit(0.5, 'openHat', 0.64)],
      2: [hit(0, 'snare', 0.98), hit(0.5, 'kick', 0.86), hit(0, 'openHat', 0.7), hit(0.5, 'openHat', 0.64)],
      3: [hit(0, 'kick', 0.94), hit(0.5, 'kick', 0.88), hit(0, 'openHat', 0.74), hit(0.5, 'openHat', 0.64)],
      4: [hit(0, 'snare', 1.0), hit(0, 'openHat', 0.72), hit(0.5, 'openHat', 0.68)],
    },
  }),

  // #14 DnB (4/4): ドラムンベース（2-step ブレイクビーツ＋ゴーストスネア）
  definePattern({
    number: 14,
    id: 'DnB',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight16',
    beats: {
      1: [hit(0, 'kick', 0.98), ...sixteenthHats(0.74, 0.42, 0.62, 0.4)],
      2: [hit(0, 'snare', 0.96), hit(0.75, 'ghostSnare', 0.42), ...sixteenthHats(0.7, 0.4, 0.58, 0.4)],
      3: [hit(0.25, 'ghostSnare', 0.38), hit(0.5, 'kick', 0.94), ...sixteenthHats(0.72, 0.42, 0.62, 0.42)],
      4: [hit(0, 'snare', 0.98), hit(0.75, 'ghostSnare', 0.36), ...sixteenthHats(0.7, 0.4, 0.6, 0.54, 'openHat')],
    },
  }),

  // #15 FUNK_1 (4/4): ファンク1（タイト16分ハット＋ゴーストノート＋シンコペーションキック）
  definePattern({
    number: 15,
    id: 'FUNK_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'funk',
    beats: {
      1: [hit(0, 'kick', 0.96), hit(0.75, 'kick', 0.74), ...sixteenthHats(0.74, 0.38, 0.58, 0.36)],
      2: [hit(0, 'snare', 0.92), hit(0.75, 'ghostSnare', 0.36), ...sixteenthHats(0.68, 0.36, 0.56, 0.38)],
      3: [hit(0.25, 'ghostSnare', 0.34), hit(0.5, 'kick', 0.88), hit(0.75, 'ghostSnare', 0.32), ...sixteenthHats(0.72, 0.36, 0.58, 0.36)],
      4: [hit(0, 'snare', 0.94), hit(0.5, 'kick', 0.72), ...sixteenthHats(0.68, 0.38, 0.56, 0.62, 'openHat')],
    },
  }),

  // #16 FUNK_2 (4/4): ファンク2（うねりの強い16分キック＆裏オープンハットアクセント）
  definePattern({
    number: 16,
    id: 'FUNK_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'funk',
    beats: {
      1: [hit(0, 'kick', 0.96), hit(0.5, 'kick', 0.72), hit(0.75, 'ghostSnare', 0.32), ...sixteenthHats(0.74, 0.38, 0.58, 0.36)],
      2: [hit(0, 'snare', 0.92), hit(0.5, 'kick', 0.76), hit(0.75, 'ghostSnare', 0.36), ...sixteenthHats(0.68, 0.36, 0.62, 0.36)],
      3: [hit(0.25, 'kick', 0.84), hit(0.75, 'kick', 0.78), ...sixteenthHats(0.72, 0.38, 0.58, 0.38)],
      4: [hit(0, 'snare', 0.94), hit(0.25, 'ghostSnare', 0.34), ...sixteenthHats(0.68, 0.38, 0.66, 0.4, 'openHat')],
    },
  }),

  // #17 HIPHOP (4/4): ヒップホップ（重いブーンバップ系キック＆タイトスネア）
  definePattern({
    number: 17,
    id: 'HIPHOP',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'hiphop',
    beats: {
      1: [hit(0, 'kick', 1.0), hit(0.5, 'kick', 0.78), ...eighthHats(0.7, 0.48)],
      2: [hit(0, 'snare', 0.96), hit(0.75, 'closedHat', 0.36), ...eighthHats(0.66, 0.46)],
      3: [hit(0, 'kick', 0.92), hit(0.75, 'kick', 0.84), ...eighthHats(0.7, 0.48)],
      4: [hit(0, 'snare', 0.96), hit(0, 'closedHat', 0.66), hit(0.5, 'openHat', 0.58)],
    },
  }),

  // #18 R'nR (4/4): ロックンロール（ドライビング・シャッフル＆4拍キック推進感）
  definePattern({
    number: 18,
    id: "R'nR",
    timeSignature: '4/4',
    feel: 'shuffle',
    fillStyle: 'shuffle',
    beats: {
      1: [hit(0, 'kick', 0.94), ...shuffleHats(0.78, 0.58, 'ride')],
      2: [hit(0, 'snare', 0.94), hit(0, 'kick', 0.68), ...shuffleHats(0.72, 0.56, 'ride')],
      3: [hit(0, 'kick', 0.92), hit(T2, 'kick', 0.72), ...shuffleHats(0.78, 0.58, 'ride')],
      4: [hit(0, 'snare', 0.96), hit(T2, 'ghostSnare', 0.4), ...shuffleHats(0.74, 0.6, 'ride')],
    },
  }),

  // #19 POP_1 (4/4): ポップス1（軽快な王道8ビート＋4拍裏オープンハット）
  definePattern({
    number: 19,
    id: 'POP_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.9), ...eighthHats(0.7, 0.52)],
      2: [hit(0, 'snare', 0.86), ...eighthHats(0.66, 0.5)],
      3: [hit(0, 'kick', 0.86), hit(0.5, 'kick', 0.74), ...eighthHats(0.68, 0.52)],
      4: [hit(0, 'snare', 0.88), ...eighthHats(0.66, 0.6, 'openHat')],
    },
  }),

  // #20 POP_2 (4/4): ポップス2（爽やか16分刻み＋2拍裏＆4拍裏キック）
  definePattern({
    number: 20,
    id: 'POP_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight16',
    beats: {
      1: [hit(0, 'kick', 0.9), ...sixteenthHats(0.68, 0.34, 0.52, 0.34)],
      2: [hit(0, 'snare', 0.86), hit(0.5, 'kick', 0.74), ...sixteenthHats(0.64, 0.34, 0.52, 0.34)],
      3: [hit(0, 'kick', 0.84), ...sixteenthHats(0.68, 0.34, 0.52, 0.34)],
      4: [hit(0, 'snare', 0.88), hit(0.5, 'kick', 0.72), ...sixteenthHats(0.64, 0.34, 0.54, 0.38)],
    },
  }),

  // #21 POP_3 (4/4): ポップス3（ディスコポップ4つ打ち＋裏オープンハット）
  definePattern({
    number: 21,
    id: 'POP_3',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.9), ...eighthHats(0.62, 0.62, 'openHat')],
      2: [hit(0, 'kick', 0.84), hit(0, 'snare', 0.88), ...eighthHats(0.6, 0.62, 'openHat')],
      3: [hit(0, 'kick', 0.88), ...eighthHats(0.62, 0.62, 'openHat')],
      4: [hit(0, 'kick', 0.84), hit(0, 'snare', 0.9), ...eighthHats(0.6, 0.66, 'openHat')],
    },
  }),

  // #22 DANCE_1 (4/4): ダンス1（王道ハウス4つ打ち＋裏オープンハット＋2・4拍スネア）
  definePattern({
    number: 22,
    id: 'DANCE_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'electronic',
    beats: {
      1: [hit(0, 'kick', 0.98), hit(0.5, 'openHat', 0.72)],
      2: [hit(0, 'kick', 0.94), hit(0, 'snare', 0.88), hit(0.5, 'openHat', 0.72)],
      3: [hit(0, 'kick', 0.96), hit(0.5, 'openHat', 0.72)],
      4: [hit(0, 'kick', 0.94), hit(0, 'snare', 0.9), hit(0.5, 'openHat', 0.76)],
    },
  }),

  // #23 DANCE_2 (4/4): ダンス2（テクノ／エレクトロ4つ打ち＋16分ハット＋4拍末キック）
  definePattern({
    number: 23,
    id: 'DANCE_2',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'electronic',
    beats: {
      1: [hit(0, 'kick', 0.98), hit(0.25, 'closedHat', 0.42), hit(0.5, 'openHat', 0.72), hit(0.75, 'closedHat', 0.44)],
      2: [hit(0, 'kick', 0.94), hit(0, 'snare', 0.88), hit(0.25, 'closedHat', 0.42), hit(0.5, 'openHat', 0.72), hit(0.75, 'closedHat', 0.44)],
      3: [hit(0, 'kick', 0.96), hit(0.25, 'closedHat', 0.42), hit(0.5, 'openHat', 0.72), hit(0.75, 'closedHat', 0.44)],
      4: [hit(0, 'kick', 0.94), hit(0, 'snare', 0.9), hit(0.25, 'closedHat', 0.42), hit(0.5, 'openHat', 0.74), hit(0.75, 'kick', 0.76)],
    },
  }),

  // #24 DANCE_3 (4/4): ダンス3（ディープハウス／リムレイヤー＆シンコペーションハット）
  definePattern({
    number: 24,
    id: 'DANCE_3',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'electronic',
    beats: {
      1: [hit(0, 'kick', 0.96), hit(0.5, 'openHat', 0.68), hit(0.75, 'rim', 0.56)],
      2: [hit(0, 'kick', 0.92), hit(0, 'snare', 0.82), hit(0, 'rim', 0.66), hit(0.5, 'openHat', 0.68)],
      3: [hit(0, 'kick', 0.94), hit(0.25, 'closedHat', 0.42), hit(0.5, 'openHat', 0.68), hit(0.75, 'closedHat', 0.46)],
      4: [hit(0, 'kick', 0.92), hit(0, 'snare', 0.84), hit(0, 'rim', 0.68), hit(0.5, 'openHat', 0.72)],
    },
  }),

  // #25 DANCE_4 (4/4): ダンス4（アップリフティング4つ打ち＋16分ドライブ＋4拍裏タムアクセント）
  definePattern({
    number: 25,
    id: 'DANCE_4',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'electronic',
    beats: {
      1: [hit(0, 'kick', 1.0), ...sixteenthHats(0.56, 0.4, 0.74, 0.44), hit(0.5, 'openHat', 0.68)],
      2: [hit(0, 'kick', 0.96), hit(0, 'snare', 0.92), ...sixteenthHats(0.56, 0.4, 0.74, 0.44), hit(0.5, 'openHat', 0.68)],
      3: [hit(0, 'kick', 0.98), ...sixteenthHats(0.56, 0.4, 0.74, 0.44), hit(0.5, 'openHat', 0.68)],
      4: [hit(0, 'kick', 0.96), hit(0, 'snare', 0.94), hit(0.5, 'openHat', 0.74), hit(0.75, 'tomMid', 0.64)],
    },
  }),

  // #26 3per4 (3/4): 3拍子ワルツ基本
  definePattern({
    number: 26,
    id: '3per4',
    timeSignature: '3/4',
    feel: 'straight',
    fillStyle: 'waltz',
    beats: {
      1: [hit(0, 'kick', 0.92), ...eighthHats(0.72, 0.46)],
      2: [hit(0, 'snare', 0.76), hit(0, 'pedalHat', 0.56), ...eighthHats(0.64, 0.44)],
      3: [hit(0, 'pedalHat', 0.62), hit(0.5, 'kick', 0.64), ...eighthHats(0.64, 0.46)],
    },
  }),

  // #27 6per8 (3/4): 3拍×3連（6/8フィール：1拍目キック・2拍目後半スネア系）
  definePattern({
    number: 27,
    id: '6per8',
    timeSignature: '3/4',
    feel: 'triplet',
    fillStyle: 'triplet',
    beats: {
      1: [hit(0, 'kick', 0.94), ...tripletHits('closedHat', 0.74, 0.44, 0.54)],
      2: [hit(T2, 'snare', 0.88), ...tripletHits('closedHat', 0.68, 0.46, 0.58)],
      3: [hit(0, 'kick', 0.72), hit(T2, 'ghostSnare', 0.34), ...tripletHits('closedHat', 0.68, 0.44, 0.54)],
    },
  }),

  // #28 5per4_1 (5/4): 5拍子1（3+2 フィール）
  definePattern({
    number: 28,
    id: '5per4_1',
    timeSignature: '5/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.94), ...eighthHats(0.74, 0.5)],
      2: [hit(0, 'snare', 0.84), ...eighthHats(0.66, 0.48)],
      3: [hit(0.5, 'kick', 0.76), ...eighthHats(0.68, 0.5)],
      4: [hit(0, 'kick', 0.88), ...eighthHats(0.72, 0.5)],
      5: [hit(0, 'snare', 0.88), ...eighthHats(0.68, 0.54)],
    },
  }),

  // #29 5per4_2 (5/4): 5拍子2（2+3 フィール）
  definePattern({
    number: 29,
    id: '5per4_2',
    timeSignature: '5/4',
    feel: 'straight',
    fillStyle: 'straight8',
    beats: {
      1: [hit(0, 'kick', 0.94), ...eighthHats(0.74, 0.5)],
      2: [hit(0, 'snare', 0.86), ...eighthHats(0.68, 0.5)],
      3: [hit(0, 'kick', 0.88), ...eighthHats(0.72, 0.5)],
      4: [hit(0, 'snare', 0.86), ...eighthHats(0.68, 0.48)],
      5: [hit(0.5, 'kick', 0.78), ...eighthHats(0.68, 0.54)],
    },
  }),

  // #30 LATIN (4/4): ラテン（ボサノバ系キック＋クラーベ風リムショット）
  definePattern({
    number: 30,
    id: 'LATIN',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'latin',
    beats: {
      1: [hit(0, 'kick', 0.86), hit(0, 'rim', 0.78), ...eighthHats(0.62, 0.46)],
      2: [hit(0.5, 'rim', 0.74), hit(0.75, 'kick', 0.72), hit(0, 'pedalHat', 0.52), ...eighthHats(0.58, 0.46)],
      3: [hit(0, 'kick', 0.84), hit(0.5, 'rim', 0.74), ...eighthHats(0.62, 0.46)],
      4: [hit(0, 'rim', 0.76), hit(0.75, 'kick', 0.74), hit(0, 'pedalHat', 0.52), ...eighthHats(0.58, 0.48)],
    },
  }),

  // #31 BALLAD_1 (4/4): バラード1（4/4 リムショット＆控えめな鳴り）
  definePattern({
    number: 31,
    id: 'BALLAD_1',
    timeSignature: '4/4',
    feel: 'straight',
    fillStyle: 'ballad',
    beats: {
      1: [hit(0, 'kick', 0.78), ...eighthHats(0.56, 0.38)],
      2: [hit(0, 'rim', 0.74), ...eighthHats(0.52, 0.36)],
      3: [hit(0, 'kick', 0.72), hit(0.5, 'kick', 0.62), ...eighthHats(0.54, 0.38)],
      4: [hit(0, 'rim', 0.76), hit(0.75, 'ghostSnare', 0.26), ...eighthHats(0.52, 0.4)],
    },
  }),

  // #32 BALLAD_2 (3/4): バラード2（3拍子・3連アルペジオ向けリムショット）
  definePattern({
    number: 32,
    id: 'BALLAD_2',
    timeSignature: '3/4',
    feel: 'triplet',
    fillStyle: 'triplet',
    beats: {
      1: [hit(0, 'kick', 0.76), ...tripletHits('ride', 0.58, 0.34, 0.42)],
      2: [hit(0, 'rim', 0.74), ...tripletHits('ride', 0.52, 0.34, 0.42)],
      3: [hit(0, 'pedalHat', 0.52), hit(T2, 'kick', 0.58), ...tripletHits('ride', 0.52, 0.34, 0.44)],
    },
  }),

  // #33 BLUES_1 (4/4): ブルース1（4/4 シャッフルライド＆2・4拍スネア）
  definePattern({
    number: 33,
    id: 'BLUES_1',
    timeSignature: '4/4',
    feel: 'shuffle',
    fillStyle: 'shuffle',
    beats: {
      1: [hit(0, 'kick', 0.88), ...shuffleHats(0.74, 0.54, 'ride')],
      2: [hit(0, 'snare', 0.84), hit(0, 'pedalHat', 0.58), hit(T2, 'ghostSnare', 0.34), ...shuffleHats(0.68, 0.52, 'ride')],
      3: [hit(0, 'kick', 0.84), ...shuffleHats(0.72, 0.54, 'ride')],
      4: [hit(0, 'snare', 0.86), hit(0, 'pedalHat', 0.58), hit(T2, 'kick', 0.66), ...shuffleHats(0.68, 0.54, 'ride')],
    },
  }),

  // #34 BLUES_2 (3/4): ブルース2（3拍子スローブルース・シャッフル）
  definePattern({
    number: 34,
    id: 'BLUES_2',
    timeSignature: '3/4',
    feel: 'shuffle',
    fillStyle: 'shuffle',
    beats: {
      1: [hit(0, 'kick', 0.88), ...shuffleHats(0.72, 0.52, 'ride')],
      2: [hit(0, 'snare', 0.84), hit(0, 'pedalHat', 0.56), ...shuffleHats(0.66, 0.5, 'ride')],
      3: [hit(0, 'pedalHat', 0.56), hit(T2, 'kick', 0.68), ...shuffleHats(0.68, 0.52, 'ride')],
    },
  }),

  // #35 JAZZ_1 (4/4): ジャズ1（4/4 スウィングライド＆2・4拍ペダルハット）
  definePattern({
    number: 35,
    id: 'JAZZ_1',
    timeSignature: '4/4',
    feel: 'swing',
    fillStyle: 'jazz',
    beats: {
      1: [hit(0, 'ride', 0.78), hit(0, 'kick', 0.5)],
      2: [hit(0, 'ride', 0.72), hit(T2, 'ride', 0.6), hit(0, 'pedalHat', 0.74)],
      3: [hit(0, 'ride', 0.76), hit(0, 'kick', 0.46), hit(T2, 'ghostSnare', 0.34)],
      4: [hit(0, 'ride', 0.72), hit(T2, 'ride', 0.62), hit(0, 'pedalHat', 0.74), hit(T2, 'kick', 0.48)],
    },
  }),

  // #36 JAZZ_2 (3/4): ジャズ2（ジャズワルツ 3/4 スウィング）
  definePattern({
    number: 36,
    id: 'JAZZ_2',
    timeSignature: '3/4',
    feel: 'swing',
    fillStyle: 'jazz',
    beats: {
      1: [hit(0, 'ride', 0.78), hit(0, 'kick', 0.54)],
      2: [hit(0, 'ride', 0.72), hit(T2, 'ride', 0.58), hit(0, 'pedalHat', 0.74)],
      3: [hit(0, 'ride', 0.72), hit(T2, 'ride', 0.56), hit(0, 'rim', 0.42)],
    },
  }),

  // #37 METRO_3 (3/4): リズムマシン系メトロノーム（3/4・フィルなし）
  definePattern({
    number: 37,
    id: 'METRO_3',
    timeSignature: '3/4',
    supportsFill: false,
    feel: 'metro',
    fillStyle: 'none',
    beats: {
      1: [hit(0, 'metroHigh', 0.96)],
      2: [hit(0, 'metroLow', 0.7)],
      3: [hit(0, 'metroLow', 0.7)],
    },
  }),

  // #38 METRO_4 (4/4): リズムマシン系メトロノーム（4/4・フィルなし）
  definePattern({
    number: 38,
    id: 'METRO_4',
    timeSignature: '4/4',
    supportsFill: false,
    feel: 'metro',
    fillStyle: 'none',
    beats: {
      1: [hit(0, 'metroHigh', 0.96)],
      2: [hit(0, 'metroLow', 0.7)],
      3: [hit(0, 'metroLow', 0.7)],
      4: [hit(0, 'metroLow', 0.7)],
    },
  }),

  // #39 METRO_5 (5/4): リズムマシン系メトロノーム（5/4・フィルなし）
  definePattern({
    number: 39,
    id: 'METRO_5',
    timeSignature: '5/4',
    supportsFill: false,
    feel: 'metro',
    fillStyle: 'none',
    beats: {
      1: [hit(0, 'metroHigh', 0.96)],
      2: [hit(0, 'metroLow', 0.7)],
      3: [hit(0, 'metroLow', 0.7)],
      4: [hit(0, 'metroLow', 0.7)],
      5: [hit(0, 'metroLow', 0.7)],
    },
  }),

  // #40 METRO (-): 拍子フリーの均等メトロノーム（現在の本体拍子を維持・フィルなし）
  definePattern({
    number: 40,
    id: 'METRO',
    timeSignature: null,
    supportsFill: false,
    feel: 'metro',
    fillStyle: 'none',
    beats: {
      1: [hit(0, 'metroHigh', 0.96)],
      2: [hit(0, 'metroLow', 0.7)],
      3: [hit(0, 'metroLow', 0.7)],
      4: [hit(0, 'metroLow', 0.7)],
    },
  }),
]);

// ID → パターン参照マップ
const PATTERN_MAP = new Map(DRUM_PATTERNS.map((pattern) => [pattern.id, pattern]));

// 拍子ごとの既定拍数
const TIME_SIG_BEATS = Object.freeze({
  '2/4': 2,
  '3/4': 3,
  '4/4': 4,
  '5/4': 5,
  '6/8': 6,
  '7/8': 7,
});

// ---------------------------------------------------------------------------
// フィルイン生成（小節後半をパターンのノリに合ったスネア＆タム回しに差し替え）
// ---------------------------------------------------------------------------

/**
 * 2拍フィル（4/4の3〜4拍目、5/4の4〜5拍目）のヒット列を生成する。
 * @param {string} fillStyle
 * @param {boolean} isFinalBeat 最終拍なら true、その1つ前の拍なら false
 */
function buildTwoBeatFillHits(fillStyle, isFinalBeat) {
  switch (fillStyle) {
    case 'straight16':
    case 'funk':
    case 'hiphop':
      return isFinalBeat
        ? [
            hit(0, 'tomHigh', 0.84),
            hit(0.25, 'tomMid', 0.86),
            hit(0.5, 'tomLow', 0.9),
            hit(0.75, 'tomLow', 0.82),
          ]
        : [
            hit(0, 'snare', 0.86),
            hit(0.25, 'ghostSnare', 0.56),
            hit(0.5, 'snare', 0.9),
            hit(0.75, 'tomHigh', 0.84),
          ];

    case 'metal':
      return isFinalBeat
        ? [
            hit(0, 'tomHigh', 0.92),
            hit(0.25, 'tomMid', 0.92),
            hit(0.5, 'tomLow', 0.96),
            hit(0.75, 'tomLow', 0.94),
            hit(0, 'kick', 0.84),
            hit(0.5, 'kick', 0.86),
          ]
        : [
            hit(0, 'snare', 0.96),
            hit(0.25, 'snare', 0.86),
            hit(0.5, 'snare', 0.94),
            hit(0.75, 'tomHigh', 0.9),
            hit(0, 'kick', 0.84),
            hit(0.5, 'kick', 0.84),
          ];

    case 'rock':
      return isFinalBeat
        ? [
            hit(0, 'tomHigh', 0.9),
            hit(0.25, 'tomMid', 0.88),
            hit(0.5, 'tomLow', 0.94),
            hit(0.75, 'snare', 0.92),
          ]
        : [
            hit(0, 'kick', 0.9),
            hit(0, 'snare', 0.92),
            hit(0.5, 'snare', 0.88),
            hit(0.75, 'tomHigh', 0.86),
          ];

    case 'electronic':
      return isFinalBeat
        ? [
            hit(0, 'kick', 0.94),
            hit(0, 'snare', 0.86),
            hit(0.25, 'tomHigh', 0.82),
            hit(0.5, 'tomMid', 0.88),
            hit(0.75, 'tomLow', 0.92),
          ]
        : [
            hit(0, 'kick', 0.94),
            hit(0, 'snare', 0.72),
            hit(0.25, 'snare', 0.76),
            hit(0.5, 'snare', 0.82),
            hit(0.75, 'snare', 0.88),
          ];

    case 'shuffle':
      return isFinalBeat
        ? [
            hit(0, 'tomHigh', 0.86),
            hit(T1, 'tomMid', 0.84),
            hit(T2, 'tomLow', 0.9),
          ]
        : [
            hit(0, 'snare', 0.88),
            hit(T1, 'ghostSnare', 0.54),
            hit(T2, 'snare', 0.86),
          ];

    case 'jazz':
      return isFinalBeat
        ? [
            hit(0, 'pedalHat', 0.72),
            hit(0, 'tomHigh', 0.74),
            hit(T2, 'tomMid', 0.76),
          ]
        : [
            hit(0, 'snare', 0.76),
            hit(T1, 'ghostSnare', 0.46),
            hit(T2, 'snare', 0.78),
          ];

    case 'ballad':
      return isFinalBeat
        ? [
            hit(0, 'tomHigh', 0.72),
            hit(0.5, 'tomMid', 0.74),
            hit(0.75, 'tomLow', 0.76),
          ]
        : [
            hit(0, 'kick', 0.72),
            hit(0.5, 'snare', 0.74),
            hit(0.75, 'snare', 0.66),
          ];

    case 'latin':
      return isFinalBeat
        ? [
            hit(0, 'pedalHat', 0.54),
            hit(0, 'tomHigh', 0.78),
            hit(0.5, 'tomMid', 0.8),
            hit(0.75, 'tomLow', 0.84),
          ]
        : [
            hit(0, 'rim', 0.76),
            hit(0.25, 'snare', 0.72),
            hit(0.5, 'tomHigh', 0.76),
            hit(0.75, 'rim', 0.74),
          ];

    case 'straight8':
    default:
      return isFinalBeat
        ? [
            hit(0, 'tomMid', 0.86),
            hit(0.5, 'tomLow', 0.9),
          ]
        : [
            hit(0, 'snare', 0.88),
            hit(0.5, 'tomHigh', 0.84),
          ];
  }
}

/**
 * 1拍フィル（3/4の3拍目など）のヒット列を生成する。
 * @param {string} fillStyle
 */
function buildSingleBeatFillHits(fillStyle) {
  switch (fillStyle) {
    case 'shuffle':
    case 'triplet':
      return [
        hit(0, 'snare', 0.84),
        hit(T1, 'tomHigh', 0.82),
        hit(T2, 'tomLow', 0.88),
      ];

    case 'jazz':
      return [
        hit(0, 'snare', 0.74),
        hit(T1, 'tomHigh', 0.68),
        hit(T2, 'tomMid', 0.74),
      ];

    case 'waltz':
    default:
      return [
        hit(0, 'snare', 0.84),
        hit(0.25, 'tomHigh', 0.8),
        hit(0.5, 'tomMid', 0.84),
        hit(0.75, 'tomLow', 0.88),
      ];
  }
}

/**
 * 指定拍がフィル対象拍かどうかを判定し、対象ならフィル用ヒット配列を返す。
 * 対象外なら null を返す。
 */
function resolveFillHitsForBeat(pattern, beat, beatsPerBar) {
  if (!pattern.supportsFill) {
    return null;
  }

  // 4拍子以上（4/4, 5/4 等）は後半2拍、3拍子以下（3/4 等）は最終1拍をフィルとする
  if (beatsPerBar >= 4) {
    if (beat === beatsPerBar - 1) {
      return buildTwoBeatFillHits(pattern.fillStyle, false);
    }
    if (beat === beatsPerBar) {
      return buildTwoBeatFillHits(pattern.fillStyle, true);
    }
    return null;
  }

  if (beat === beatsPerBar) {
    return buildSingleBeatFillHits(pattern.fillStyle);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 公開純粋ヘルパー関数
// ---------------------------------------------------------------------------

/**
 * パターン ID が有効かどうかを返す。
 * @param {string} patternId
 * @returns {boolean}
 */
export function hasDrumPattern(patternId) {
  return typeof patternId === 'string' && PATTERN_MAP.has(patternId);
}

/**
 * パターン ID を正規化し、不正値なら既定パターン ID ('8beat_1') を返す。
 * @param {string} patternId
 * @returns {string}
 */
export function normalizeDrumPatternId(patternId) {
  return hasDrumPattern(patternId) ? patternId : DEFAULT_DRUM_PATTERN_ID;
}

/**
 * 指定 ID のドラムパターン定義を取得する。不正値時は既定パターン ('8beat_1') を返す。
 * @param {string} patternId
 */
export function getDrumPattern(patternId) {
  return PATTERN_MAP.get(normalizeDrumPatternId(patternId));
}

/**
 * 拍子文字列に対応するデフォルトのドラムパターン ID を返す。
 * - '4/4' -> '8beat_1'
 * - '3/4' -> '3per4'
 * - '5/4' -> '5per4_1'
 * - その他 ('2/4', '6/8', '7/8' 等) -> 'METRO'
 *
 * @param {string} timeSig
 * @returns {string}
 */
export function getDefaultPatternForTimeSignature(timeSig) {
  switch (timeSig) {
    case '4/4':
      return '8beat_1';
    case '3/4':
      return '3per4';
    case '5/4':
      return '5per4_1';
    default:
      return 'METRO';
  }
}

/**
 * 指定パターンが指定拍子と互換性があるかを判定する。
 * `#40 METRO`（timeSignature === null）は全拍子と互換とする。
 *
 * @param {string} patternId
 * @param {string} timeSig
 * @returns {boolean}
 */
export function isPatternCompatibleWithTimeSignature(patternId, timeSig) {
  const pattern = getDrumPattern(patternId);
  if (pattern.timeSignature === null) {
    return true;
  }
  return pattern.timeSignature === timeSig;
}

/**
 * 指定パターン・拍（1始まり）に対する発音ヒット一覧を返す純粋関数。
 *
 * @param {string} patternId
 * @param {number} beat 1始まりの拍番号（1..beatsPerBar）
 * @param {object} [options]
 * @param {boolean} [options.isFillBar=false] フィルイン小節なら true
 * @param {number} [options.beatsPerBar] 1小節の拍数（省略時はパターンの拍子から自動決定）
 * @param {boolean} [options.isPostFillDownbeat=false] フィル直後の次小節1拍目なら true
 * @returns {Array<{ offset: number, instrument: string, velocity: number, isDownbeatAnchor: boolean }>}
 */
export function getPatternBeatHits(patternId, beat, options = {}) {
  const beatNum = Math.floor(Number(beat));
  if (!Number.isFinite(beatNum) || beatNum < 1) {
    return [];
  }

  const pattern = getDrumPattern(patternId);
  const {
    isFillBar = false,
    beatsPerBar,
    isPostFillDownbeat = false,
  } = options;

  const defaultBeatsPerBar = pattern.timeSignature ? (TIME_SIG_BEATS[pattern.timeSignature] ?? 4) : 4;
  const effectiveBeatsPerBar =
    Number.isFinite(Number(beatsPerBar)) && Number(beatsPerBar) >= 1
      ? Math.floor(Number(beatsPerBar))
      : defaultBeatsPerBar;

  if (beatNum > effectiveBeatsPerBar) {
    return [];
  }

  let rawHits;

  // #40 METRO は任意の拍子（2/4〜7/8）で 1拍目アクセント＋他拍通常音を生成
  if (pattern.id === 'METRO') {
    rawHits = beatNum === 1 ? [hit(0, 'metroHigh', 0.96)] : [hit(0, 'metroLow', 0.7)];
  } else {
    const fillHits = isFillBar ? resolveFillHitsForBeat(pattern, beatNum, effectiveBeatsPerBar) : null;
    rawHits = fillHits ?? pattern.beats[beatNum] ?? [];
  }

  const result = rawHits.map((entry) => ({
    offset: entry.offset,
    instrument: entry.instrument,
    velocity: entry.velocity,
    isDownbeatAnchor: beatNum === 1 && entry.offset === 0,
  }));

  // フィルイン直後の次小節 1 拍目表にクラッシュシンバルを追加して着地感を出す
  if (isPostFillDownbeat && beatNum === 1 && pattern.supportsFill) {
    const hasCrashAtDownbeat = result.some((entry) => entry.offset === 0 && entry.instrument === 'crash');
    if (!hasCrashAtDownbeat) {
      result.push({
        offset: 0,
        instrument: 'crash',
        velocity: 0.85,
        isDownbeatAnchor: true,
      });
    }
  }

  result.sort((a, b) => a.offset - b.offset);
  return result;
}
