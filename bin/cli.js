#!/usr/bin/env node
import fs from 'node:fs';
import {
  computeLiquidationWaterfall,
  formatCapTableMarkdown,
  formatWaterfallMarkdown,
  solveCapTable,
} from '../src/index.js';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`yc-safe v${VERSION} — Stacked YC Post-Money SAFE, Option Pool Shuffle & Liquidation Waterfall CLI

Usage:
  yc-safe convert <captable.json> [--format md|json]
  yc-safe waterfall <waterfall.json> [--exit <amount>] [--format md|json]

Options:
  --exit <number>       Override exit valuation(s) (comma-separated allowed, e.g. 25000000,75000000)
  --format <md|json>    Output format: md (Markdown) or json (default: md)
  -v, --version         Print version
  -h, --help            Show this help message

Interactive Browser GUI (Stacked YC SAFE, Option Pool Shuffle, Exit Waterfall & QSBS Tax):
  https://capsheet.hanzilla.co
`);
}

function parseFlags(args) {
  const flags = { format: 'md' };
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    const next = () => {
      if (i + 1 >= args.length) throw new Error(`Missing value for ${a}`);
      i += 1;
      return args[i];
    };
    if (a === '-h' || a === '--help') flags.help = true;
    else if (a === '-v' || a === '--version') flags.version = true;
    else if (a === '--format') flags.format = next().toLowerCase();
    else if (a === '--exit') {
      flags.exits = next()
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0);
    } else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else positionals.push(a);
  }
  if (!['md', 'markdown', 'json'].includes(flags.format)) {
    throw new Error('--format must be "md" or "json".');
  }
  return { flags, positionals };
}

function readJsonFile(filePath) {
  if (!filePath) throw new Error('Missing input JSON file path.');
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  if (argv.includes('-v') || argv.includes('--version')) {
    console.log(VERSION);
    process.exit(0);
  }

  const cmd = argv[0];
  const { flags, positionals } = parseFlags(argv.slice(1));

  if (cmd === 'convert') {
    const input = readJsonFile(positionals[0]);
    const result = solveCapTable(input);
    console.log(
      flags.format === 'json'
        ? JSON.stringify(result, null, 2)
        : formatCapTableMarkdown(result)
    );
    return;
  }

  if (cmd === 'waterfall') {
    const input = readJsonFile(positionals[0]);
    if (flags.exits && flags.exits.length > 0) {
      input.exitValuations = flags.exits;
    }
    const result = computeLiquidationWaterfall(input);
    console.log(
      flags.format === 'json'
        ? JSON.stringify(result, null, 2)
        : formatWaterfallMarkdown(result)
    );
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run "yc-safe --help" for usage.`);
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
