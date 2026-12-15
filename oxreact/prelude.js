// Runs before the app inside the Oxreact desktop runtime (see oxreact.config.ts).
// Fills web APIs that runtime lacks but the bundle touches at load time.
(function () {
  // TanStack Start's client builds a ByteLengthQueuingStrategy at module load.
  if (!("ByteLengthQueuingStrategy" in globalThis)) {
    globalThis.ByteLengthQueuingStrategy = class ByteLengthQueuingStrategy {
      constructor(init) {
        this.highWaterMark = init.highWaterMark;
      }
      size(chunk) {
        return chunk.byteLength;
      }
    };
  }
  if (!("CountQueuingStrategy" in globalThis)) {
    globalThis.CountQueuingStrategy = class CountQueuingStrategy {
      constructor(init) {
        this.highWaterMark = init.highWaterMark;
      }
      size() {
        return 1;
      }
    };
  }
})();
