import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readGps } from '../public/exif.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-'));
const base = 'http://127.0.0.1:3199';
const admin = 'test-only-moderation';
let child;

test.before(async () => {
  child = spawn(process.execPath, [path.join(import.meta.dirname, '../server.js')], {
    env: { ...process.env, PORT: '3199', HOST: '127.0.0.1', DATA_DIR: dir, ADMIN_TOKEN: admin, TRUST_PROXY: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ok, fail) => { child.stdout.once('data', ok); child.once('exit', () => fail(new Error('serveur arrêté'))); });
});
test.after(async () => {
  const gone = new Promise((ok) => child.once('exit', ok));
  child.kill();
  await gone;
  fs.rmSync(dir, { recursive: true, force: true });
});

const seg = (marker, body) => {
  const h = Buffer.from([0xff, marker, 0, 0]);
  h.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([h, body]);
};
// EXIF GPS : 48°51'30" N, 2°21'0" O
function exif() {
  const t = Buffer.alloc(128);
  t.write('II'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  const entry = (o, tag, type, n, val) => { t.writeUInt16LE(tag, o); t.writeUInt16LE(type, o + 2); t.writeUInt32LE(n, o + 4); t.writeUInt32LE(val, o + 8); };
  t.writeUInt16LE(1, 8); entry(10, 0x8825, 4, 1, 26);
  t.writeUInt16LE(4, 26);
  entry(28, 1, 2, 2, 78); entry(40, 2, 5, 3, 80); entry(52, 3, 2, 2, 87); entry(64, 4, 5, 3, 104);
  [48, 1, 51, 1, 30, 1, 2, 1, 21, 1, 0, 1].forEach((n, k) => t.writeUInt32LE(n, 80 + k * 4));
  return Buffer.concat([Buffer.from('Exif\0\0'), t]);
}
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]), seg(0xe1, exif()), seg(0xfe, Buffer.from('SECRET')),
  seg(0xdb, Buffer.alloc(65, 1)), seg(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0])),
  seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([1, 2, 3, 0xff, 0xd9]), Buffer.from('CACHE'),
]);
const post = (url, body, headers = {}) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const auth = { Authorization: 'Bearer ' + admin };
const spot = { lat: 48.8584123, lng: 2.2945987, type: 'tag', note: ' sous  le pont ', photo: jpeg.toString('base64') };
const list = async () => (await fetch(base + '/api/spots')).json();
const add = async (ip) => (await post('/api/spots', spot, { 'X-Forwarded-For': ip })).json();

test('lecture du GPS dans la photo', () => {
  const g = readGps(new Uint8Array(jpeg).buffer);
  assert.ok(Math.abs(g.lat - 48.858333) < 1e-5);
  assert.ok(Math.abs(g.lng + 2.35) < 1e-5);
});

test('lecture du GPS dans un HEIC, et absence de GPS', () => {
  const heic = Buffer.concat([Buffer.from('\0\0\0\x18ftypheic....Exif....E'), Buffer.from([0, 0, 0, 6]), exif(), Buffer.alloc(50)]);
  const g = readGps(new Uint8Array(heic).buffer);
  assert.ok(Math.abs(g.lat - 48.858333) < 1e-5);
  assert.ok(Math.abs(g.lng + 2.35) < 1e-5);
  assert.equal(readGps(new Uint8Array(500).fill(0x45).buffer), null);
  assert.equal(readGps(new ArrayBuffer(0)), null);
});

test('ajout, validation, publication, signalement', async () => {
  const { id } = await add('a');
  assert.equal((await list()).length, 0);
  assert.equal((await fetch(`${base}/photos/${id}.jpg`)).status, 404);
  assert.equal((await fetch(`${base}/photos/${id}.jpg`, { headers: auth })).status, 200);

  assert.equal((await post(`/api/admin/${id}/approve`, {}, auth)).status, 200);
  const [s] = await list();
  assert.deepEqual([s.lat, s.lng, s.note], [48.8584, 2.2946, 'sous le pont']);
  assert.equal(s.delete_hash, undefined);

  const photo = Buffer.from(await (await fetch(`${base}/photos/${id}.jpg`)).arrayBuffer());
  for (const word of ['Exif', 'SECRET', 'CACHE']) assert.equal(photo.includes(word), false);
  assert.equal(photo.readUInt16BE(photo.length - 2), 0xffd9);

  for (let i = 0; i < 3; i++) await post(`/api/spots/${id}/report`, {});
  assert.equal((await list()).length, 0);
});

test('seul le bon navigateur peut supprimer son ajout', async () => {
  const { id, deleteKey } = await add('b');
  assert.equal((await post(`/api/spots/${id}/delete`, { key: 'faux' })).status, 403);
  assert.equal((await post(`/api/spots/${id}/delete`, { key: deleteKey })).status, 200);
  assert.equal(fs.existsSync(path.join(dir, 'photos', id + '.jpg')), false);
});

test('refus des entrées invalides et des accès non autorisés', async () => {
  const h = { 'X-Forwarded-For': 'c' };
  assert.equal((await post('/api/spots', { ...spot, lat: 99 }, h)).status, 400);
  assert.equal((await post('/api/spots', { ...spot, type: 'x' }, h)).status, 400);
  assert.equal((await post('/api/spots', { ...spot, photo: Buffer.alloc(500, 'a').toString('base64') }, h)).status, 400);
  assert.equal((await fetch(base + '/api/admin/queue')).status, 401);
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(base + '/data/admin-token.txt')).status, 404);
});

test('limite de débit', async () => {
  const codes = [];
  for (let i = 0; i < 16; i++) codes.push((await post('/api/spots', {}, { 'X-Forwarded-For': 'd' })).status);
  assert.equal(codes[14], 400);
  assert.equal(codes[15], 429);
});
