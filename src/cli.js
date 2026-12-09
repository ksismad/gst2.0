#!/usr/bin/env node
/**
 * Command line entry point.
 *
 * All commands print JSON to stdout. A failed validation exits non-zero, so
 * this composes in scripts and CI.
 */

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { validateGstin, generateGstin } from './domain/gstin.js';
import { defaultHsnIndex, SAMPLE_DATA_NOTICE } from './domain/rates.js';
import { computeInvoice } from './domain/tax-engine.js';
import { buildGstr1, validateGstr1 } from './documents/gstr1.js';
import { buildGstr3b, computeLiability } from './documents/gstr3b.js';
import { dueDate } from './documents/common.js';
import { startServer } from './server.js';
import { startMockNic } from './providers/mock/nic-mock.js';

const serialise = (value) =>
  JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item), 2);

async function readJsonFile(path) {
  const text = path === '-' ? await readStdin() : await readFile(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error.message}`);
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function invoiceFrom(document) {
  if (document && document.invoice) return document.invoice;
  return document;
}

const HELP = `gst-forge — free GST toolkit (local only)

Usage:
  gst-forge gstin <gstin>                      validate a GSTIN
  gst-forge gstin-generate <state> <pan> [sfx]  build a checksum-valid GSTIN
  gst-forge hsn <code>                         look up a rate in the loaded dataset
  gst-forge compute <file|->                   compute an invoice from JSON
  gst-forge gstr1 <file|-> [--raw]             build GSTR-1 JSON
  gst-forge gstr1-validate <file|->            validate a GSTR-1 document
  gst-forge gstr3b <file|-> [--raw]            build GSTR-3B JSON and set-off
  gst-forge due-date <GSTR1|GSTR3B|CMP08> <MMYYYY> [turnover]
  gst-forge serve [--port N] [--host H]        start the local HTTP API
  gst-forge mock-nic [--port N]                start the NIC test double

Examples:
  gst-forge gstin 29ABCDE1234F1Z5
  gst-forge compute examples/invoice-b2b.json
  gst-forge gstr1 examples/gstr1-input.json > gstr1.json
`;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(HELP);
    return 0;
  }

  switch (command) {
    case 'gstin': {
      const value = rest[0];
      if (!value) throw new Error('usage: gst-forge gstin <gstin>');
      const result = validateGstin(value);
      process.stdout.write(`${serialise(result)}\n`);
      return result.valid ? 0 : 1;
    }
    case 'gstin-generate': {
      const [stateCode, pan, suffix] = rest;
      if (!stateCode || !pan) throw new Error('usage: gst-forge gstin-generate <state> <pan> [suffix]');
      const gstin = generateGstin(stateCode, pan, suffix);
      process.stdout.write(`${serialise(validateGstin(gstin))}\n`);
      return 0;
    }
    case 'hsn': {
      const code = rest[0];
      if (!code) throw new Error('usage: gst-forge hsn <code>');
      const match = defaultHsnIndex().lookup(code);
      process.stdout.write(`${serialise(match ? { ...match, notice: SAMPLE_DATA_NOTICE } : { code, found: false })}\n`);
      return match ? 0 : 1;
    }
    case 'compute': {
      const path = rest[0];
      if (!path) throw new Error('usage: gst-forge compute <file|->');
      const document = await readJsonFile(path);
      const invoice = computeInvoice(invoiceFrom(document));
      process.stdout.write(`${serialise(invoice)}\n`);
      return invoice.valid ? 0 : 1;
    }
    case 'gstr1': {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { raw: { type: 'boolean' } },
        allowPositionals: true,
      });
      const path = positionals[0];
      if (!path) throw new Error('usage: gst-forge gstr1 <file|-> [--raw]');
      const result = buildGstr1(await readJsonFile(path));
      process.stdout.write(`${serialise(values.raw ? result.document : result)}\n`);
      return result.valid ? 0 : 1;
    }
    case 'gstr1-validate': {
      const path = rest[0];
      if (!path) throw new Error('usage: gst-forge gstr1-validate <file|->');
      const parsed = await readJsonFile(path);
      const result = validateGstr1(parsed.document ?? parsed);
      process.stdout.write(`${serialise(result)}\n`);
      return result.valid ? 0 : 1;
    }
    case 'gstr3b': {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { raw: { type: 'boolean' } },
        allowPositionals: true,
      });
      const path = positionals[0];
      if (!path) throw new Error('usage: gst-forge gstr3b <file|-> [--raw]');
      const result = buildGstr3b(await readJsonFile(path));
      process.stdout.write(`${serialise(values.raw ? result.document : result)}\n`);
      return result.valid ? 0 : 1;
    }
    case 'itc-setoff': {
      const path = rest[0];
      if (!path) throw new Error('usage: gst-forge itc-setoff <file|->');
      const body = await readJsonFile(path);
      process.stdout.write(`${serialise(computeLiability(body))}\n`);
      return 0;
    }
    case 'due-date': {
      const [kind, fp, turnover] = rest;
      if (!kind || !fp) throw new Error('usage: gst-forge due-date <GSTR1|GSTR3B|CMP08> <MMYYYY> [turnover]');
      process.stdout.write(`${serialise({ kind, fp, dueDate: dueDate(kind, fp, { aggregateTurnover: Number(turnover ?? 0) }) })}\n`);
      return 0;
    }
    case 'serve': {
      const { values } = parseArgs({
        args: rest,
        options: { port: { type: 'string' }, host: { type: 'string' } },
        allowPositionals: false,
      });
      const app = await startServer({
        port: values.port === undefined ? undefined : Number(values.port),
        host: values.host,
      });
      console.log(`gst-forge API listening on ${app.url}`);
      return await new Promise((resolve) => {
        const shutdown = () => app.close().then(() => resolve(0));
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
    }
    case 'mock-nic': {
      const { values } = parseArgs({
        args: rest,
        options: { port: { type: 'string' } },
        allowPositionals: false,
      });
      const mock = await startMockNic({ port: values.port === undefined ? 4100 : Number(values.port) });
      console.log(`mock NIC listening on ${mock.url}`);
      console.log('Test double only. Not the NIC IRP or EWB service.');
      return await new Promise((resolve) => {
        const shutdown = () => mock.close().then(() => resolve(0));
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
    }
    default:
      process.stderr.write(`unknown command ${command}\n\n${HELP}`);
      return 2;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`${error.message}\n`);
    if (process.env.GST_FORGE_DEBUG === '1') process.stderr.write(`${error.stack}\n`);
    process.exitCode = 1;
  });
