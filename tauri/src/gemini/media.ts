// Media exists only between an explicit picker action and the end of the
// current live review. Nothing here touches the skill recorder or chat.
import workletUrl from "./microphone.js?url&no-inline";

export type Packet =
  | { kind: "audio" | "video"; data: string }
  | { kind: "question"; text: string };

export function windowOnly(stream: MediaStream) {
  const [track] = stream.getVideoTracks();
  return (
    stream.getTracks().length === 1 &&
    track?.getSettings().displaySurface === "window" &&
    track.readyState === "live"
  );
}

const options: DisplayMediaStreamOptions = {
  video: {
    displaySurface: "window",
    width: { ideal: 1440, max: 1600 },
    frameRate: { ideal: 1, max: 2 },
  },
  audio: false,
  monitorTypeSurfaces: "exclude",
  surfaceSwitching: "exclude",
  selfBrowserSurface: "exclude",
  systemAudio: "exclude",
} as DisplayMediaStreamOptions;

export function pixels(w: number, h: number) {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return;
  const ratio = Math.min(1, 1440 / w, 1080 / h);
  return [
    Math.max(1, Math.floor(w * ratio)),
    Math.max(1, Math.floor(h * ratio)),
  ] as const;
}

export function pcmSamples(encoded: string) {
  if (!encoded || encoded.length > 512 * 1024) return;
  const bytes = atob(encoded);
  if (!bytes.length || bytes.length % 2) return;
  const samples = new Float32Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i++) {
    const signed =
      ((bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8)) << 16) >>
      16;
    samples[i] = signed / 32768;
  }
  return samples;
}

export class LiveMedia {
  private stopped = false;
  private window?: MediaStream;
  private mic?: MediaStream;
  private context?: AudioContext;
  private processor?: AudioWorkletNode;
  private video = document.createElement("video");
  private canvas = document.createElement("canvas");
  private pending = new Set<AudioBufferSourceNode>();
  private cursor = 0;
  private cycle = 0;
  private lastPicture = -1;
  constructor(
    private readonly onEnd: (reason?: string) => void,
    private readonly forward: (cycle: number, packet: Packet) => void,
  ) {}
  private hold(stream: MediaStream) {
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      throw "ENDED";
    }
    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (!this.stopped) this.onEnd();
      };
    }
    return stream;
  }
  async start(microphone: boolean, sound: boolean) {
    const devices = navigator.mediaDevices;
    if (!devices?.getDisplayMedia) throw "UNSUPPORTED";
    // Must be the original button gesture, with no IPC or prompt beforehand.
    try {
      this.window = this.hold(await devices.getDisplayMedia(options));
    } catch (e) {
      if (
        e === "ENDED" ||
        (e instanceof DOMException &&
          ["AbortError", "NotAllowedError"].includes(e.name))
      )
        throw "CANCELLED";
      throw "CAPTURE";
    }
    if (!windowOnly(this.window)) throw "WINDOW";
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = this.window;
    await this.video.play();
    if (this.stopped) throw "ENDED";
    if (microphone || sound) {
      this.context = new AudioContext({
        sampleRate: 16000,
        latencyHint: "interactive",
      });
      await this.context.resume();
      if (this.stopped) throw "ENDED";
    }
    if (microphone && this.context) {
      try {
        this.mic = this.hold(
          await devices.getUserMedia({
            video: false,
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
            },
          }),
        );
        if (
          this.mic.getVideoTracks().length ||
          this.mic.getAudioTracks().length !== 1 ||
          this.context.sampleRate !== 16000
        )
          throw "MIC";
        await this.context.audioWorklet.addModule(workletUrl);
        if (this.stopped) throw "ENDED";
        this.processor = new AudioWorkletNode(
          this.context,
          "metis-microphone",
          {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          },
        );
        this.processor.port.onmessage = (
          event: MessageEvent<{ cycle: number; pcm: ArrayBuffer }>,
        ) => {
          if (
            this.stopped ||
            !this.cycle ||
            event.data?.cycle !== this.cycle ||
            event.data.pcm?.byteLength !== 3200
          )
            return;
          const data = btoa(
            String.fromCharCode(...new Uint8Array(event.data.pcm)),
          );
          this.forward(this.cycle, { kind: "audio", data });
        };
        this.processor.onprocessorerror = () => this.onEnd("MIC");
        this.context.createMediaStreamSource(this.mic).connect(this.processor);
        this.processor.connect(this.context.destination);
      } catch {
        throw "MIC";
      }
    }
  }
  tick(cycle: number) {
    if (this.stopped) return;
    if (this.cycle !== cycle) {
      this.silence();
      this.cycle = cycle;
      this.processor?.port.postMessage(cycle);
    }
    if (!cycle) return;
    if (!this.window || !windowOnly(this.window)) return this.onEnd("WINDOW");
    const track = this.window.getVideoTracks()[0];
    if (
      track.muted ||
      this.video.readyState < 2 ||
      this.video.currentTime === this.lastPicture
    )
      return;
    const size = pixels(this.video.videoWidth, this.video.videoHeight);
    if (!size) return;
    try {
      this.lastPicture = this.video.currentTime;
      const [width, height] = size;
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      const context = this.canvas.getContext("2d", { alpha: false });
      if (!context) throw "CAPTURE";
      context.drawImage(this.video, 0, 0, width, height);
      let data = this.canvas.toDataURL("image/jpeg", 0.77).split(",")[1];
      if (data?.length > 699048)
        data = this.canvas.toDataURL("image/jpeg", 0.45).split(",")[1];
      context.clearRect(0, 0, width, height);
      if (!data || data.length > 699048) throw "CAPTURE";
      this.forward(cycle, { kind: "video", data });
    } catch {
      this.onEnd("CAPTURE");
    }
  }
  play(data: string) {
    const audio = this.context;
    if (this.stopped || !audio || !this.cycle) return;
    const pcm = pcmSamples(data);
    if (!pcm) return;
    if (this.cursor > audio.currentTime + 3) this.silence();
    const buffer = audio.createBuffer(1, pcm.length, 24000);
    buffer.copyToChannel(pcm, 0);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    this.pending.add(source);
    source.onended = () => {
      this.pending.delete(source);
      source.disconnect();
    };
    this.cursor = Math.max(audio.currentTime, this.cursor);
    source.start(this.cursor);
    this.cursor += buffer.duration;
  }
  silence() {
    for (const node of this.pending) {
      node.stop();
      node.disconnect();
    }
    this.pending.clear();
    this.cursor = 0;
  }
  stop() {
    this.stopped = true;
    this.cycle = 0;
    for (const stream of [this.window, this.mic]) {
      stream?.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
    }
    this.window = this.mic = undefined;
    this.video.pause();
    this.video.srcObject = null;
    this.canvas.width = this.canvas.height = 0;
    this.silence();
    this.processor?.port.close();
    this.processor?.disconnect();
    this.processor = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}
