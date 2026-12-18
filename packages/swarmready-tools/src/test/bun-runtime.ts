// CLI fixtures run as if Bun ran the CLI script behind a node name.
Object.defineProperty(process.versions, "bun", { value: "1.4.3" });
