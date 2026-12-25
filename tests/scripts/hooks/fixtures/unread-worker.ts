export {}

declare const self: Worker

// A Worker whose reader could not finish the call and whose check gives no refusal.
self.onmessage = () => self.postMessage({ unread: "a stub's cause" })
