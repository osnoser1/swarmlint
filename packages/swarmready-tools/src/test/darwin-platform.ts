// CLI fixtures run as if on macOS. Only this process sees the change; the
// supervised helpers it starts run on the real platform.
Object.defineProperty(process, "platform", { value: "darwin" });
