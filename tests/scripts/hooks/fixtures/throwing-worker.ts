export {}

declare const self: Worker

// A check that throws inside its Worker, as one that errors on its input would.
self.onmessage = () => {
  throw new Error("the stub check threw")
}
