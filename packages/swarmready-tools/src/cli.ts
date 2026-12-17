#!/usr/bin/env node
import { basename } from "node:path";

import { main } from "./main.ts";
import { scanFlag, writeProcessScan } from "./worktree/observation.ts";

const args = process.argv.slice(2);
if (args[0] === scanFlag) writeProcessScan(args.slice(1));
else await main(args, basename(process.argv[1] ?? ""));
