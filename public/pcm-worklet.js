// Turns the microphone's sound into what live speech to text wants: 16-bit mono, 16,000
// samples a second, a tenth of a second at a time. Runs in the browser's audio thread.
const RATE = 16_000, PIECE = RATE / 10;

registerProcessor("pcm", class extends AudioWorkletProcessor {
  piece = new Int16Array(PIECE);
  filled = 0;
  sum = 0;
  count = 0;
  /** How far we are between two samples of the slower sound. */
  position = 0;

  process([input]) {
    const channel = input[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.sum += sample;
      this.count++;
      this.position += RATE / sampleRate;
      while (this.position >= 1) {
        this.position--;
        const average = this.sum / this.count;
        this.piece[this.filled++] = Math.max(-1, Math.min(1, average)) * 32_767;
        if (this.position < 1) this.sum = this.count = 0;
        if (this.filled === PIECE) {
          this.port.postMessage(this.piece.buffer, [this.piece.buffer]);
          this.piece = new Int16Array(PIECE);
          this.filled = 0;
        }
      }
    }
    return true;
  }
});
