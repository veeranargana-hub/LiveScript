import { Transcript, type ProviderEvent, type Segment } from './transcript.ts';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const button = (id: string) => get<HTMLButtonElement>(id);
const transcript = new Transcript();
const area = get('transcript');
const status = (value: string, active = false) => {
  get('status').textContent = value;
  get('indicator').toggleAttribute('data-active', active);
};
const notice = (value: string) => { get('notice').textContent = value; };
function formattedItems() {
  let previous: number | undefined;
  return transcript.ordered().filter(item => item.text.trim()).map(item => {
    const paragraph = item.paragraph ?? 0;
    const words = item.text.trim().replace(/\s+/g, ' ');
    const separator = previous === undefined ? '' : previous !== paragraph ? '\n\n' : /^[,.;:!?]/.test(words) ? '' : ' ';
    previous = paragraph;
    return { item, content: separator + words };
  });
}
const text = () => formattedItems().map(part => part.content).join('');
let popout: Window | null = null;
function updatePopout() {
  if (!popout || popout.closed) return;
  const body = popout.document.body;
  body.textContent = text() || 'Waiting for transcript…';
  if (input('follow').checked) popout.scrollTo(0, body.scrollHeight);
}
button('popout').onclick = () => {
  if (popout && !popout.closed) { popout.focus(); return; }
  popout = window.open('', '_blank', 'popup,width=600,height=320');
  if (!popout) { notice('Allow pop-ups to open the transcript window.'); return; }
  popout.document.title = 'Transcript · LiveScript';
  popout.document.body.style.cssText = 'font: 18px/1.5 system-ui; padding: 1rem; white-space: pre-wrap; overflow-wrap: anywhere; color-scheme: light dark; background: Canvas; color: CanvasText';
  updatePopout();
};
window.addEventListener('pagehide', () => popout?.close());
let drawing = false;
function draw() {
  updatePopout();
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const items = formattedItems();
    area.replaceChildren(...items.map(({ item, content }) => {
      const row = document.createElement('span');
      row.className = item.final ? '' : 'provisional';
      row.textContent = content;
      return row;
    }));
    if (!items.length) {
      const placeholder = document.createElement('p');
      placeholder.className = 'placeholder';
      placeholder.textContent = 'Your transcript will appear here.';
      area.append(placeholder);
    }
    if (input('follow').checked) area.scrollTop = area.scrollHeight;
  });
}

class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function api<T = void>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new RequestError(response.status, error.error || 'LiveScript service unavailable');
  }
  return response.status === 204 ? undefined as T : response.json();
}

interface Room { id: string; invite: string; expires: string }
interface Run {
  room: Room;
  stream: MediaStream;
  peer: RTCPeerConnection;
  channel: RTCDataChannel;
  audio: AudioContext;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  started: number;
  lastVoice: number;
  silenceDelay: number;
  paragraph: number;
  committedParagraphs: number[];
  speech: number;
  pending: number;
  paused: boolean;
  closing: boolean;
  correctionQueue: Promise<void>;
  timer?: number;
}
let room: Room | undefined;
let run: Run | undefined;
let shared = false;
let busy = false;
const queued = new Map<string, Segment>();
let delivery: Promise<void> | undefined;
let expiryTimer = 0;
const roomPath = (value: Room) => '/sessions/' + value.id;
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.';
function refresh() {
  get('actions').hidden = shared;
  get('recording-controls').hidden = !shared;
  get('sheet').hidden = !shared && !invite && !transcript.ordered().length;
  button('start').hidden = !!run;
  button('start').disabled = !!run || busy;
  button('private').disabled = !!room || busy;
  get('sharing').hidden = !shared;
  for (const id of ['pause', 'stop', 'duration']) get(id).hidden = !run;
  button('pause').textContent = run?.paused ? 'Resume' : 'Pause';
  button('clear').disabled = !!run || shared;
}
function withFeedback(action: () => Promise<void>) {
  notice('');
  void action().catch(error => notice(errorText(error)));
}
async function ensureRoom() {
  if (!room) {
    const created = await api<Room>('/sessions', 'POST');
    room = created;
    expiryTimer = window.setTimeout(() => {
      if (room !== created) return;
      if (run) void finish('Session expired');
      else { room = undefined; shared = false; refresh(); status('Session expired'); }
    }, Math.max(0, Date.parse(created.expires) - Date.now()));
  }
  return room;
}
async function disconnectRoom() {
  const current = room;
  window.clearTimeout(expiryTimer);
  room = undefined;
  shared = false;
  refresh();
  if (current) await api(roomPath(current), 'DELETE').catch(error => {
    if (!(error instanceof RequestError) || error.status !== 404) throw error;
  });
}
function flush(current: Run) {
  if (delivery || !queued.size) return;
  delivery = (async () => {
    while (queued.size) {
      const entry = queued.entries().next().value;
      if (!entry) return;
      const [id, item] = entry;
      queued.delete(id);
      const result = await api<{viewers: number}>(roomPath(current.room) + '/transcript', 'POST', item);
      get('viewers').textContent = result.viewers + (result.viewers === 1 ? ' viewer' : ' viewers');
    }
  })().catch(error => {
    queued.clear();
    notice('Sharing interrupted. ' + errorText(error));
  }).finally(() => { delivery = undefined; });
}
function commit(current: Run) {
  if (current.channel.readyState !== 'open' || current.speech < 120) return;
  current.channel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
  current.speech = 0;
  current.committedParagraphs.push(current.paragraph);
  current.pending++;
}
function tick(current: Run) {
  const elapsed = Math.floor((Date.now() - current.started) / 1000);
  get('duration').textContent = [Math.floor(elapsed / 60), elapsed % 60].map(n => String(n).padStart(2, '0')).join(':');
  if (current.paused || current.closing || current.channel.readyState !== 'open') return;
  current.analyser.getFloatTimeDomainData(current.samples);
  let energy = 0;
  for (const sample of current.samples) energy += sample * sample;
  if (Math.sqrt(energy / current.samples.length) >= .012) {
    const now = performance.now();
    if (current.lastVoice && now - current.lastVoice >= current.silenceDelay) current.paragraph++;
    current.lastVoice = now;
    current.speech += 40;
  } else if (performance.now() - current.lastVoice >= 650) {
    commit(current);
  }
  if (current.speech >= 15000) commit(current);
}
function englishText(value: string) {
  const letters = [...value].filter(char => /\p{L}/u.test(char));
  return !letters.length || letters.filter(char => /\p{Script=Latin}/u.test(char)).length / letters.length >= 0.8;
}
async function correctEnglish(current: Run, item: Segment) {
  if (current.closing || !input('auto-correct').checked || !item.final) return;
  const result = await api<{ text: string }>(roomPath(current.room) + '/correct', 'POST', { text: item.text });
  if (!input('auto-correct').checked || current.closing || !result.text.trim() || !englishText(result.text)) return;
  const correction: Segment = { ...item, text: result.text.trim(), revision: item.revision + 1, final: true };
  transcript.accept(correction);
  draw();
  if (shared) queued.set(item.id, correction);
}
function receive(current: Run, data: string) {
  let message: ProviderEvent;
  try { message = JSON.parse(data); } catch { return; }
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'error') {
    current.pending = Math.max(0, current.pending - 1);
    notice('OpenAI reported a transcription error.');
  }
  if (['conversation.item.input_audio_transcription.completed',
    'conversation.item.input_audio_transcription.failed'].includes(message.type)) {
    current.pending = Math.max(0, current.pending - 1);
  }
  const committed = message.type === 'input_audio_buffer.committed';
  const paragraph = committed ? current.committedParagraphs.shift() : undefined;
  const item = transcript.provider(message, paragraph ?? current.paragraph, committed);
  if (!item) return;
  if (message.type === 'conversation.item.input_audio_transcription.completed' && !englishText(item.text)) return;
  draw();
  if (shared) queued.set(item.id, item);
  if (input('auto-correct').checked && item.final) {
    current.correctionQueue = current.correctionQueue.then(() => correctEnglish(current, item)).catch(error => notice('English correction failed. ' + errorText(error)));
  }
}
async function finish(label: string) {
  const current = run;
  if (!current || current.closing) return;
  current.closing = true;
  status('Stopping…');
  commit(current);
  current.stream.getTracks().forEach(track => track.stop());
  const until = performance.now() + 2500;
  while (current.pending && performance.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  if (current.pending) notice('Some final text did not arrive before the session closed.');
  window.clearInterval(current.timer);
  current.peer.close();
  await current.audio.close();
  if (shared) {
    await delivery;
    await current.correctionQueue;
    flush(current);
    await delivery;
  }
  run = undefined;
  await disconnectRoom().catch(error => notice(errorText(error)));
  status(label);
  refresh();
}
async function start() {
  if (busy || run) return;
  if (!input('consent').checked) { notice('Confirm everyone has agreed before starting.'); return; }
  if (!navigator.mediaDevices?.getUserMedia) { notice('Microphone capture requires HTTPS or localhost.'); return; }
  busy = true;
  refresh();
  let stream: MediaStream | undefined;
  let peer: RTCPeerConnection | undefined;
  let audio: AudioContext | undefined;
  try {
    // Capture while the Start click still grants permission to choose a shared tab.
    const device = get<HTMLSelectElement>('microphone').value;
    if (input('tab-audio').checked) {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: device ? { deviceId: { exact: device } } : true });
    }
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error('The selected source did not share audio.');
    audio = new AudioContext();
    await audio.resume();
    const localAudio = new MediaStream([track]);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(localAudio).connect(analyser);
    const currentRoom = await ensureRoom();
    const keywords = input('keywords').value.split(',').map(term => term.trim()).filter(Boolean);
    const token = await api<{value: string}>(roomPath(currentRoom) + '/openai-token', 'POST', { keywords });
    status('Connecting…');
    peer = new RTCPeerConnection();
    peer.addTrack(track, localAudio);
    const channel = peer.createDataChannel('oai-events');
    const current: Run = { room: currentRoom, stream, peer, channel, audio, analyser,
      samples: new Float32Array(analyser.fftSize), started: Date.now(), lastVoice: 0,
      speech: 0, pending: 0, paused: false, closing: false, correctionQueue: Promise.resolve(),
      paragraph: 0, committedParagraphs: [],
      silenceDelay: Number(get<HTMLSelectElement>('silence-delay').value) * 1000 };
    channel.onmessage = event => receive(current, event.data);
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const response = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token.value, 'Content-Type': 'application/sdp' },
      body: offer.sdp, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('OpenAI rejected the WebRTC connection.');
    await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() });
    run = current;
    transcript.reset();
    draw();
    channel.onopen = () => status('Live · recording', true);
    status(channel.readyState === 'open' ? 'Live · recording' : 'Connecting…', true);
    channel.onclose = () => { if (!current.closing) void finish('Disconnected'); };
    track.onended = () => void finish('Audio source ended');
    peer.onconnectionstatechange = () => {
      if (current.closing) return;
      if (peer?.connectionState === 'disconnected') status('Reconnecting…', !current.paused);
      if (peer?.connectionState === 'connected') status(current.paused ? 'Paused' : 'Live · recording', !current.paused);
      if (peer?.connectionState === 'failed') void finish('Disconnected');
    };
    current.timer = window.setInterval(() => { tick(current); if (shared) flush(current); }, 40);
    void microphones();
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    peer?.close();
    await audio?.close();
    status('Ready');
    if (room) {
      await disconnectRoom().catch(() => {});
    }
    throw error;
  } finally { busy = false; refresh(); }
}

async function microphones() {
  const select = get<HTMLSelectElement>('microphone');
  const current = select.value;
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
  const options = devices?.filter(device => device.kind === 'audioinput' && device.deviceId)
    .map((device, i) => new Option(device.label || 'Microphone ' + (i + 1), device.deviceId));
  select.replaceChildren(new Option('System default', ''), ...(options ?? []));
  if ([...select.options].some(option => option.value === current)) select.value = current;
}

function view(id: string, invite: string) {
  get('speaker').hidden = true;
  get('download').hidden = true;
  get('clear').hidden = true;
  document.title = 'Shared transcript · LiveScript';
  let sequence = -1;
  let attempts = 0;
  const connect = () => {
    status(attempts ? 'Reconnecting…' : 'Connecting…');
    const endpoint = new URL('/api/sessions/' + encodeURIComponent(id) + '/ws', location.origin);
    endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(endpoint);
    socket.onopen = () => socket.send(JSON.stringify({ invite }));
    socket.onmessage = event => {
      const frame = JSON.parse(event.data);
      if (frame.version !== 1) return;
      if (frame.type === 'snapshot') {
        transcript.reset(frame.items ?? []);
        sequence = frame.sequence;
        attempts = 0;
        status('Live');
      } else if (frame.type === 'item' && frame.sequence === sequence + 1) {
        sequence = frame.sequence;
        transcript.accept(frame.item);
      } else {
        socket.close(4001, 'Resync');
        return;
      }
      draw();
    };
    socket.onclose = event => {
      if (event.code === 1000 || event.code === 1008) { status('Session ended or invitation unavailable'); return; }
      if (++attempts <= 5) window.setTimeout(connect, attempts * 700);
      else status('Disconnected');
    };
    window.addEventListener('pagehide', () => socket.close(), { once: true });
  };
  connect();
}

button('copy').onclick = () => withFeedback(async () => { await navigator.clipboard.writeText(text()); notice('Transcript copied.'); });
button('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([text()], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'livescript.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
button('clear').onclick = () => { transcript.reset(); draw(); };
input('size').oninput = () => { area.style.fontSize = input('size').value + 'px'; };
get<HTMLSelectElement>('theme').onchange = event => {
  document.documentElement.style.colorScheme = (event.target as HTMLSelectElement).value.toLowerCase();
};
const invitation = new URLSearchParams(location.hash.slice(1));
const id = invitation.get('room');
const invite = invitation.get('invite');
if (id && invite) {
  view(id, invite);
} else {
  void microphones();
  navigator.mediaDevices?.addEventListener('devicechange', () => void microphones());
  button('join').onclick = () => {
    const panel = get('join-panel');
    panel.hidden = !panel.hidden;
    button('join').setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) input('join-link').focus();
  };
  get<HTMLFormElement>('join-form').onsubmit = event => {
    event.preventDefault();
    try {
      const link = new URL(input('join-link').value);
      if (link.origin !== location.origin || !/^#room=[a-f0-9]{64}&invite=[a-f0-9]{64}$/.test(link.hash)) throw new Error();
      location.hash = link.hash;
      location.reload();
    } catch { notice('Enter a LiveScript invitation from this server.'); }
  };
  button('start').onclick = () => withFeedback(start);
  button('private').onclick = () => withFeedback(async () => {
    await ensureRoom();
    shared = true;
    transcript.reset();
    draw();
    get('join-panel').hidden = true;
    get('viewers').textContent = '0 viewers';
    refresh();
  });
  button('pause').onclick = () => {
    if (!run || run.closing) return;
    if (!run.paused) commit(run);
    run.paused = !run.paused;
    run.stream.getAudioTracks().forEach(track => { track.enabled = !run?.paused; });
    button('pause').textContent = run.paused ? 'Resume' : 'Pause';
    status(run.paused ? 'Paused' : 'Live · recording', !run.paused);
  };
  button('stop').onclick = () => withFeedback(() => finish('Stopped'));
  input('auto-correct').onchange = () => { if (!input('auto-correct').checked) run?.correctionQueue.catch(() => {}); };
  button('end').onclick = () => withFeedback(async () => {
    if (run) await finish('Session ended');
    else await disconnectRoom();
  });
  button('invite').onclick = () => withFeedback(async () => {
    if (!room) return;
    const url = new URL('/', location.origin);
    url.hash = new URLSearchParams({ room: room.id, invite: room.invite }).toString();
    await navigator.clipboard.writeText(url.href);
    notice('Private invitation copied.');
  });
  button('revoke').onclick = () => withFeedback(async () => {
    const current = room;
    if (!current) return;
    current.invite = (await api<{invite: string}>(roomPath(current) + '/invite', 'POST')).invite;
    get('viewers').textContent = '0 viewers';
    notice('Previous invitations revoked.');
  });
  window.setInterval(() => {
    if (!room || !shared) return;
    void api<{viewers: number}>(roomPath(room) + '/status', 'POST').then(result => {
      get('viewers').textContent = result.viewers + (result.viewers === 1 ? ' viewer' : ' viewers');
    }).catch(() => {});
  }, 4000);
  window.addEventListener('pagehide', () => {
    run?.stream.getTracks().forEach(track => track.stop());
    run?.peer.close();
    if (room) void fetch('/api' + roomPath(room), { method: 'DELETE', keepalive: true });
  });
}
refresh();
