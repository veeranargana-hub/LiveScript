import { test, expect } from '@playwright/test';

test('speaker consent, private viewing, final correction, pause and microphone release', async ({ browser }) => {
  const speaker = await browser.newContext({ permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
  const viewer = await browser.newContext();
  try {
    await speaker.addInitScript(() => {
      const testing = window as Window & {
        testChannel?: EventTarget;
        testTrack?: MediaStreamTrack;
      };
      class MockChannel extends EventTarget {
        readyState = 'open';
        set onmessage(listener: (event: MessageEvent) => void) {
          this.addEventListener('message', event => listener(event as MessageEvent));
        }
        send() {}
      }
      class MockPeer {
        addTrack(track: MediaStreamTrack) { testing.testTrack = track; }
        createDataChannel() {
          const channel = new MockChannel();
          testing.testChannel = channel;
          return channel;
        }
        async createOffer() { return { type: 'offer', sdp: 'mock-offer' }; }
        async setLocalDescription() {}
        async setRemoteDescription() {}
        close() {}
      }
      Object.defineProperty(window, 'RTCPeerConnection', { value: MockPeer });
    });
    const page = await speaker.newPage();
    await page.route('**/openai-token', route => route.fulfill({ json: { value: 'browser-mock' } }));
    await page.route('https://api.openai.com/v1/realtime/calls', route => route.fulfill({
      body: 'mock-answer',
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,content-type' }
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Create session' }).click();
    await page.getByLabel('Owner password').fill('local-e2e-only');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Copy invitation' }).click();
    await expect(page.getByText('Private invitation copied.')).toBeVisible();
    const invitation = await page.evaluate(() => navigator.clipboard.readText());
    const watch = await viewer.newPage();
    await watch.goto(invitation);
    await expect(watch.getByText('Live', { exact: true })).toBeVisible();
    await expect(watch.getByRole('button', { name: 'Start microphone' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Start microphone' }).click();
    await expect(page.getByText('Confirm everyone has agreed before starting.')).toBeVisible();
    await page.getByLabel('Everyone being recorded has agreed.').check();
    await page.getByRole('button', { name: 'Start microphone' }).click();
    await expect(page.getByText('Live · recording')).toBeVisible();
    await page.evaluate(() => {
      const channel = (window as Window & { testChannel: EventTarget }).testChannel;
      channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'Cube lay'
      }) }));
    });
    await expect(watch.getByText('Cube lay')).toHaveClass('provisional');
    const opened = watch.waitForEvent('popup');
    await watch.getByRole('button', { name: 'Transcript window' }).click();
    const popup = await opened;
    await expect(popup.locator('body')).toHaveText('Cube lay');
    await page.evaluate(() => {
      const channel = (window as Window & { testChannel: EventTarget }).testChannel;
      channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'Kubelet'
      }) }));
    });
    await expect(watch.getByText('Kubelet')).toBeVisible();
    await expect(popup.locator('body')).toHaveText('Kubelet');
    await expect(watch.getByText('Cube lay')).toHaveCount(0);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page.getByText('Live · recording')).toBeVisible();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
    await expect(watch.getByText('Session ended or invitation unavailable')).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { testTrack: MediaStreamTrack }).testTrack.readyState)).toBe('ended');
  } finally {
    await speaker.close();
    await viewer.close();
  }
});
