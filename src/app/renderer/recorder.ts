/**
 * The screen recorder: the screen or a window, with the computer's own sound, into one file, and
 * the webcam with the microphone into another, both started together so they line up. Each file
 * is written to disk as it's recorded.
 */

export interface RecorderApi {
  screenSources(): Promise<{ id: string; name: string; screen: boolean; thumbnail: string }[]>;
  /** Says what the next screen capture records. Returns whether the computer's own sound can be recorded. */
  chooseCapture(id: string, sound: boolean): Promise<boolean>;
  recordingOpen(kind: 'Screen' | 'Webcam', extension: 'webm' | 'mp4', near: string | null, at: string | null): Promise<number>;
  recordingWrite(id: number, chunk: ArrayBuffer): Promise<void>;
  /** Finishes a file, as an MP4, and returns where it is, or null if there was nothing in it or it isn't kept. */
  recordingClose(id: number, keep: boolean): Promise<string | null>;
  recordingStarted(): Promise<void>;
  recordingStopped(): Promise<void>;
  onRecorderStop(listener: () => void): void;
}

export interface RecorderHost {
  /** A clip beside which the recordings are kept, if any. */
  near(): string | null;
  status(text: string): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const CAMERA_KEY = 'gps-dials.recorder-camera';
const MIC_KEY = 'gps-dials.recorder-mic';
const FPS_KEY = 'gps-dials.recorder-fps';
/** Megabits a second for each, plenty for text on screen and a face. */
const SCREEN_MBPS = 16;
const WEBCAM_MBPS = 8;

/** The best format this computer's recorder offers: H.264 in MP4 if it can, which needs no converting afterwards. */
function pickFormat(sound: boolean): { mimeType: string; extension: 'webm' | 'mp4' } {
  const options: { mimeType: string; extension: 'webm' | 'mp4' }[] = [
    { mimeType: sound ? 'video/mp4;codecs=avc1.640033,mp4a.40.2' : 'video/mp4;codecs=avc1.640033', extension: 'mp4' },
    { mimeType: sound ? 'video/mp4;codecs=avc1,mp4a.40.2' : 'video/mp4;codecs=avc1', extension: 'mp4' },
    { mimeType: sound ? 'video/webm;codecs=h264,opus' : 'video/webm;codecs=h264', extension: 'webm' },
    { mimeType: sound ? 'video/webm;codecs=vp9,opus' : 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  return options.find(o => MediaRecorder.isTypeSupported(o.mimeType)) ?? options.at(-1)!;
}

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (now = new Date()) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;

/** One stream recorded into one file, a chunk every second, written as it comes. */
async function startTake(api: RecorderApi, stream: MediaStream, kind: 'Screen' | 'Webcam', near: string | null, at: string, mbps: number) {
  const format = pickFormat(stream.getAudioTracks().length > 0);
  const id = await api.recordingOpen(kind, format.extension, near, at);
  const recorder = new MediaRecorder(stream, { mimeType: format.mimeType, videoBitsPerSecond: mbps * 1e6, audioBitsPerSecond: 192000 });
  let writing: Promise<void> = Promise.resolve();
  recorder.addEventListener('dataavailable', event => {
    if (!event.data.size) return;
    const blob = event.data;
    // In order, one after another, so the file is never written out of turn.
    writing = writing.then(async () => api.recordingWrite(id, await blob.arrayBuffer()));
  });
  const stopped = new Promise<void>(resolve => recorder.addEventListener('stop', () => resolve(), { once: true }));
  return {
    recorder,
    async finish(keep: boolean): Promise<string | null> {
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      await writing.catch(() => {});
      stream.getTracks().forEach(track => track.stop());
      return api.recordingClose(id, keep);
    },
  };
}

export function createRecorder(api: RecorderApi, host: RecorderHost) {
  const dialog = $<HTMLDialogElement>('recorder-dialog');
  let source: string | null = null;
  let preview: MediaStream | null = null;
  let level: { context: AudioContext; frame: number } | null = null;
  let takes: Awaited<ReturnType<typeof startTake>>[] = [];
  let done: ((made: { screen: string; webcam: string | null }) => void) | null = null;
  let stopping = false;

  async function listSources(): Promise<void> {
    const box = $('recorder-sources');
    box.textContent = 'Looking for screens and windows';
    let sources: Awaited<ReturnType<RecorderApi['screenSources']>>;
    try {
      sources = await api.screenSources();
    } catch (error) {
      box.textContent = `Couldn't list the screens: ${(error as Error).message ?? error}`;
      return;
    }
    if (!sources.some(s => s.id === source)) source = sources.find(s => s.screen)?.id ?? sources[0]?.id ?? null;
    box.replaceChildren(...sources.map(s => {
      const button = document.createElement('button');
      button.type = 'button';
      button.classList.toggle('chosen', s.id === source);
      button.title = s.name;
      const image = document.createElement('img');
      if (s.thumbnail) image.src = s.thumbnail;
      image.alt = '';
      const name = document.createElement('span');
      name.textContent = s.screen ? (sources.filter(x => x.screen).length > 1 ? s.name : 'Whole screen') : s.name;
      button.append(image, name);
      button.addEventListener('click', () => {
        source = s.id;
        for (const other of box.querySelectorAll('button')) other.classList.toggle('chosen', other === button);
      });
      return button;
    }));
  }

  async function listDevices(): Promise<void> {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    const fill = (select: HTMLSelectElement, kind: MediaDeviceKind, none: string, saved: string | null) => {
      // "No webcam" or "No microphone" is a choice too, so it's kept rather than swapped for the first device.
      const chosen = select.options.length ? select.value : saved;
      const found = devices.filter(d => d.kind === kind && d.deviceId !== 'communications');
      select.replaceChildren(new Option(none, ''), ...found.map((d, i) => new Option(d.label || `${kind === 'videoinput' ? 'Camera' : 'Microphone'} ${i + 1}`, d.deviceId)));
      select.value = chosen === '' || found.some(d => d.deviceId === chosen) ? chosen ?? '' : found[0]?.deviceId ?? '';
    };
    fill($<HTMLSelectElement>('recorder-camera'), 'videoinput', 'No webcam', localStorage.getItem(CAMERA_KEY));
    fill($<HTMLSelectElement>('recorder-mic'), 'audioinput', 'No microphone', localStorage.getItem(MIC_KEY));
  }

  const cameraConstraints = (id: string): MediaTrackConstraints => ({ deviceId: { exact: id }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } });
  const micConstraints = (id: string): MediaTrackConstraints => ({ deviceId: { exact: id }, echoCancellation: false, autoGainControl: false, noiseSuppression: true });

  function stopPreview(): void {
    preview?.getTracks().forEach(track => track.stop());
    preview = null;
    if (level) {
      cancelAnimationFrame(level.frame);
      void level.context.close();
      level = null;
    }
    $<HTMLVideoElement>('recorder-camera-preview').srcObject = null;
    $('recorder-level').style.width = '0';
  }

  /** Shows the webcam and how loud the microphone is, so you can check both before starting. */
  async function startPreview(): Promise<void> {
    stopPreview();
    const camera = $<HTMLSelectElement>('recorder-camera').value;
    const mic = $<HTMLSelectElement>('recorder-mic').value;
    if (!camera && !mic) return;
    try {
      preview = await navigator.mediaDevices.getUserMedia({ video: camera ? cameraConstraints(camera) : false, audio: mic ? micConstraints(mic) : false });
    } catch (error) {
      $('recorder-note').textContent = `Couldn't use the webcam or microphone: ${(error as Error).message ?? error}. Check they're plugged in and allowed in Windows' privacy settings.`;
      return;
    }
    // Their names only show once they've been used, so the lists are filled again.
    await listDevices();
    const video = $<HTMLVideoElement>('recorder-camera-preview');
    video.srcObject = preview;
    void video.play().catch(() => {});
    if (preview.getAudioTracks().length) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(preview).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const draw = () => {
        analyser.getFloatTimeDomainData(data);
        const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
        $('recorder-level').style.width = `${Math.min(100, Math.sqrt(peak) * 100)}%`;
        if (level) level.frame = requestAnimationFrame(draw);
      };
      level = { context, frame: requestAnimationFrame(draw) };
    }
  }

  /** Says what went wrong, in the dialog if it's open and in the status bar. */
  function fail(text: string): void {
    $('recorder-note').textContent = text;
    host.status(text);
  }

  async function start(): Promise<void> {
    if (!source) {
      $('recorder-note').textContent = 'Pick a screen or window to record.';
      return;
    }
    const camera = $<HTMLSelectElement>('recorder-camera').value;
    const mic = $<HTMLSelectElement>('recorder-mic').value;
    const fps = Number($<HTMLSelectElement>('recorder-fps').value) || 30;
    const sound = $<HTMLInputElement>('recorder-sound').checked;
    localStorage.setItem(CAMERA_KEY, camera);
    localStorage.setItem(MIC_KEY, mic);
    localStorage.setItem(FPS_KEY, String(fps));
    stopPreview();
    const canHaveSound = await api.chooseCapture(source, sound);
    let screen: MediaStream;
    let webcam: MediaStream | null = null;
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: sound && canHaveSound });
    } catch (error) {
      fail(`Couldn't record that: ${(error as Error).message ?? error}`);
      return;
    }
    try {
      if (camera || mic) webcam = await navigator.mediaDevices.getUserMedia({ video: camera ? cameraConstraints(camera) : false, audio: mic ? micConstraints(mic) : false });
    } catch (error) {
      screen.getTracks().forEach(track => track.stop());
      fail(`Couldn't use the webcam or microphone: ${(error as Error).message ?? error}`);
      return;
    }
    // A microphone without a webcam is recorded with the screen, so it isn't lost.
    if (webcam && !camera) {
      screen = new MediaStream([...screen.getVideoTracks(), ...mixedSound([screen, webcam])]);
      webcam = null;
    }
    const near = host.near();
    const at = stamp();
    try {
      takes = [await startTake(api, screen, 'Screen', near, at, SCREEN_MBPS)];
      if (webcam) takes.push(await startTake(api, webcam, 'Webcam', near, at, WEBCAM_MBPS));
    } catch (error) {
      host.status(`Couldn't start recording: ${(error as Error).message ?? error}`);
      for (const take of takes) void take.finish(false);
      takes = [];
      return;
    }
    // Both start together, a second's worth at a time.
    for (const take of takes) take.recorder.start(1000);
    // Sharing ends if the window being recorded is closed, which stops the recording too.
    screen.getVideoTracks()[0]?.addEventListener('ended', () => void stop());
    stopping = false;
    await api.recordingStarted();
    host.status('Recording. Press Stop on the bar at the top of the screen to finish.');
  }

  /** The screen's sound and the microphone mixed into one track. */
  function mixedSound(streams: MediaStream[]): MediaStreamTrack[] {
    const withSound = streams.filter(s => s.getAudioTracks().length);
    if (withSound.length <= 1) return withSound.flatMap(s => s.getAudioTracks());
    const context = new AudioContext();
    const out = context.createMediaStreamDestination();
    for (const s of withSound) context.createMediaStreamSource(s).connect(out);
    return out.stream.getAudioTracks();
  }

  async function stop(): Promise<void> {
    if (stopping || !takes.length) return;
    stopping = true;
    await api.recordingStopped();
    host.status('Saving the recording');
    const finished = takes;
    takes = [];
    try {
      const [screen, webcam] = await Promise.all(finished.map(take => take.finish(true)));
      if (!screen) {
        host.status('Nothing was recorded.');
        return;
      }
      host.status(`Saved the recording${webcam ? ' and the webcam' : ''} in ${screen.replace(/[\\/][^\\/]+$/, '')}.`);
      done?.({ screen, webcam: webcam ?? null });
    } catch (error) {
      host.status(`Couldn't save the recording: ${(error as Error).message ?? error}`);
    }
  }

  api.onRecorderStop(() => void stop());
  dialog.addEventListener('close', () => {
    stopPreview();
    if (dialog.returnValue === 'start') void start();
  });
  $('recorder-start').addEventListener('click', event => {
    if (!source) {
      event.preventDefault();
      $('recorder-note').textContent = 'Pick a screen or window to record.';
    }
  });
  $('recorder-camera').addEventListener('change', () => void startPreview());
  $('recorder-mic').addEventListener('change', () => void startPreview());

  return {
    recording: () => takes.length > 0,
    async open(finished: (made: { screen: string; webcam: string | null }) => void): Promise<void> {
      if (takes.length) return;
      done = finished;
      $('recorder-note').textContent = '';
      $<HTMLSelectElement>('recorder-fps').value = localStorage.getItem(FPS_KEY) ?? '30';
      $('recorder-sound-row').hidden = !navigator.userAgent.includes('Windows');
      dialog.returnValue = '';
      dialog.showModal();
      await Promise.all([listSources(), listDevices()]);
      await startPreview();
    },
  };
}
