import test from 'node:test';
import assert from 'node:assert/strict';
import { Transcript } from './transcript.ts';

test('provisional text is replaced by the provider final and late deltas are discarded', () => {
  const transcript = new Transcript();
  const id = 'a';
  transcript.provider({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: 'Cube ' });
  transcript.provider({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: 'lay' });
  assert.equal(transcript.ordered()[0].text, 'Cube lay');
  transcript.provider({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: 'Kubelet' });
  transcript.provider({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: 'late' });
  assert.deepEqual(transcript.ordered(), [{ id, text: 'Kubelet', revision: 3, final: true }]);
});

test('out-of-order completion converges when commit metadata arrives', () => {
  const speaker = new Transcript();
  const viewer = new Transcript();
  for (const event of [
    { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b', transcript: 'second' },
    { type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'first' },
    { type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: 'a' },
  ]) {
    const item = speaker.provider(event);
    assert.ok(item);
    viewer.accept(item);
  }
  assert.deepEqual(speaker.ordered().map(item => item.text), ['first', 'second']);
  assert.deepEqual(viewer.ordered(), speaker.ordered());
});
