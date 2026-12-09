import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metadataCandidateVisible, METADATA_PREVIEW_MIN_SCORE } from '../../web/src/ui/metadata-candidates';

test('metadata previews discard empty provider identities despite valid album/cover and score', () => {
  for (const title of ['', ' \t\r\n', '　\u00a0', '「」', '  「　」  ']) {
    assert.equal(metadataCandidateVisible({ title, artist: '', album: 'An album', score: 90,
      patchPreview: { album: 'An album' } }), false, JSON.stringify(title));
  }
  for (const invalid of [null, undefined, false, [], 'candidate', {}, { title: 123, score: 90 }]) {
    assert.equal(metadataCandidateVisible(invalid), false);
  }
});

test('metadata preview floor removes ten-point noise while preserving manual and medium/high choices', () => {
  assert.equal(METADATA_PREVIEW_MIN_SCORE, 30);
  for (const score of [0, 10, 29, NaN, Infinity, -Infinity]) {
    assert.equal(metadataCandidateVisible({ title: '光の庭', score }), false, String(score));
  }
  for (const score of [30, 43, 59, 60, 72, 85, 100]) {
    assert.equal(metadataCandidateVisible({ title: '光の庭', score }), true, String(score));
  }
});

test('valid title-only matches and international song names survive candidate cleaning', () => {
  for (const title of ['光の庭', ' 夜、明け ', 'Hikari', '123', '🎵']) {
    assert.equal(metadataCandidateVisible({ title, artist: '', album: 'Sun Dance', score: 100 }), true, title);
  }
  assert.equal(metadataCandidateVisible({ title: '光の庭', artist: '', album: '', score: 72 }), true);
});
