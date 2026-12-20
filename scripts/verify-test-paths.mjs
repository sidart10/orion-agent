#!/usr/bin/env node

import { statSync } from 'node:fs';
import { resolve } from 'node:path';

const requestedPaths = process.argv.slice(2);

if (requestedPaths.length === 0) {
  console.error('verify-test-paths: expected at least one test path');
  process.exitCode = 1;
} else {
  const missingPaths = requestedPaths.filter((requestedPath) => {
    try {
      return !statSync(resolve(requestedPath)).isFile();
    } catch {
      return true;
    }
  });

  if (missingPaths.length > 0) {
    console.error('verify-test-paths: requested test paths are missing or not files:');
    for (const missingPath of missingPaths) {
      console.error(`- ${missingPath}`);
    }
    process.exitCode = 1;
  }
}
