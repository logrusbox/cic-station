#!/usr/bin/env node
// Starts the read-only board service. Configuration: docs/RUNNING.md.
import {loadConfig, startFromConfig} from './service.mjs';

try {
  const cfg = loadConfig();
  const {server, service} = await startFromConfig(cfg);
  const {address, port} = server.address();
  console.log(`cic-station board on http://${address}:${port}/ (refresh every ${cfg.refreshMinutes} min)`);
  const stop = () => { service.stop(); server.close(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) {
  console.error(`cic-station board: ${e.message}`);
  process.exit(1);
}
