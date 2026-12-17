// A single channel from a 16 kHz AudioContext. Do not play the microphone
// through the speakers. A packet covers 100 ms, not a recording.
class LiveMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.offset = 0;
    this.bytes = new DataView(new ArrayBuffer(3200));
    this.port.onmessage = (event) => {
      this.cycle = event.data;
      this.offset = 0;
    };
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input && this.cycle) {
      for (const value of input) {
        const sample = Math.max(-1, Math.min(1, value));
        this.bytes.setInt16(
          this.offset,
          sample * (sample < 0 ? 32768 : 32767),
          true,
        );
        this.offset += 2;
        if (this.offset === this.bytes.byteLength) {
          const pcm = this.bytes.buffer;
          this.port.postMessage({ cycle: this.cycle, pcm }, [pcm]);
          this.bytes = new DataView(new ArrayBuffer(3200));
          this.offset = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("metis-microphone", LiveMicrophone);
