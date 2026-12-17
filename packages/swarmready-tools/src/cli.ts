#!/usr/bin/env node
import { basename } from "node:path";

import { main } from "./main.ts";

await main(process.argv.slice(2), basename(process.argv[1] ?? ""));
