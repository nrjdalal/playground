export {}

declare const self: Worker

// A Worker whose message handler throws outside check(), which catches its own errors.
self.onmessage = () => {
  throw new Error("the stub handler threw")
}
