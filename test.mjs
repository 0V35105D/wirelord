// Checks the rules without OBS. Run with: node --test test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

const PORT = 4461, dir = mkdtempSync(join(tmpdir(), 'wirelord-')), file = join(dir, 'state.json'), looks = join(dir, 'looks')
const saved = () => JSON.parse(readFileSync(file, 'utf8'))
let server
function call(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: PORT, method, path, headers: { 'content-type': 'application/json', ...headers } }, response => {
      response.resume(); response.on('end', () => resolve(response.statusCode))
    })
    r.on('error', reject)
    r.end(body && JSON.stringify(body))
  })
}
const fetched = async path => (await fetch(`http://127.0.0.1:${PORT}${path}`)).json()
const look = { name: 'Mine', colors: { background: '#000000', card: '#111111', text: '#FFFFFF', wire: '#CCCCCC', alert: '#FF0000' }, fonts: { heading: '', body: 'Fira Code' }, size: 'large', spacing: 'compact' }
before(async () => {
  // Stands in for a desktop that has zenity but not kdialog.
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin/zenity'), '#!/bin/sh\necho "/picked/$1.png"\n', { mode: 0o755 })
  writeFileSync(file, JSON.stringify({ outputs: {}, wires: {}, types: { a: 'text', b: 'text', pic: 'image' } }))
  // Its own home and config folders, and a port nobody uses, keep the test away from the real OBS.
  mkdirSync(join(dir, 'obs-studio/plugin_config/obs-websocket'), { recursive: true })
  writeFileSync(join(dir, 'obs-studio/plugin_config/obs-websocket/config.json'), '{"server_port":4462}')
  server = spawn(process.execPath, [join(import.meta.dirname, 'server.mjs')], { env: { ...process.env, WIRELORD_PORT: PORT, WIRELORD_DATA: dir, XDG_CONFIG_HOME: dir, HOME: dir, PATH: join(dir, 'bin') } })
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', reject) })
})
after(() => server.kill())

test('one output feeds many inputs, and a new wire replaces the old one', async () => {
  assert.equal(await call('PUT', '/api/outputs/one', { value: 'Hello' }), 200)
  assert.equal(await call('PUT', '/api/outputs/two', { value: 'Bye', app: 'Picker' }), 200)
  for (const input of ['a', 'b']) assert.equal(await call('PUT', `/api/wires/${input}`, { output: 'one' }), 200)
  assert.deepEqual(saved().wires, { a: 'one', b: 'one' })
  await call('PUT', '/api/wires/a', { output: 'two' })
  assert.deepEqual(saved().wires, { a: 'two', b: 'one' })
})
test('unplugging is remembered until OBS can blank the input', async () => {
  assert.equal(await call('PUT', '/api/wires/b', { output: null }), 200)
  assert.equal(saved().wires.b, null)
})
test('wires only fit their own type', async () => {
  assert.equal(await call('PUT', '/api/wires/pic', { output: 'one' }), 409)
  assert.equal(await call('PUT', '/api/wires/unknown', { output: 'one' }), 404)
  assert.equal(await call('PUT', '/api/wires/a', { output: 'constructor' }), 404)
})
test('a wired output cannot be deleted', async () => {
  assert.equal(await call('DELETE', '/api/outputs/two'), 409)
  assert.equal(await call('DELETE', '/api/outputs/one'), 200)
})
test('only a real change counts as an edit', async () => {
  const { edited } = saved().outputs.two
  assert.ok(edited > 0)
  await new Promise(resolve => setTimeout(resolve, 5))
  await call('PUT', '/api/outputs/two', { value: 'Bye' })
  assert.equal(saved().outputs.two.edited, edited)
  await call('PUT', '/api/outputs/two', { value: 'Bye now' })
  assert.ok(saved().outputs.two.edited > edited)
})
test('bad values are refused', async () => {
  for (const body of [{ value: 5 }, { type: 'image', value: '/etc/hostname' }, { type: 'image', value: '/missing.png' }, { type: 'web', value: 'file:///etc/passwd' }, { type: 'smell' }, { name: ' ' }])
    assert.equal(await call('PUT', '/api/outputs/bad', body), 400)
  assert.equal(await call('PUT', '/api/outputs/two', { type: 'image' }), 409)
})
test('other websites are refused', async () => {
  assert.equal(await call('PUT', '/api/outputs/x', { value: 'x' }, { origin: 'https://example.com' }), 403)
  assert.equal(await call('GET', '/events', null, { host: 'example.com' }), 403)
  assert.equal(await call('PUT', '/api/outputs/x', { value: 'x' }, { 'content-type': 'text/plain' }), 415)
  // A page elsewhere can ask for an image without saying where it comes from, but the browser tells.
  for (const site of ['cross-site', 'same-site']) assert.equal(await call('GET', '/api/looks', null, { 'sec-fetch-site': site }), 403)
  assert.equal(await call('GET', '/api/looks', null, { 'sec-fetch-site': 'same-origin' }), 200)
  assert.equal(await call('GET', '/', null, { 'sec-fetch-site': 'cross-site' }), 200, 'a link to the page still works')
})
test('a broken address is refused', async () => {
  assert.equal(await call('GET', '//'), 400)
})
test('looks are files in a folder, read fresh each time', async () => {
  writeFileSync(join(looks, 'From a friend.json'), JSON.stringify(look))
  writeFileSync(join(looks, 'broken.json'), '{')
  const listed = (await fetched('/api/looks')).looks
  assert.deepEqual(listed.map(l => l.file), ['From a friend.json', 'broken.json', 'kick.json', 'obs.json', 'overlord.json', 'twitch.json', 'youtube.json'])
  assert.deepEqual(listed.filter(l => l.problem).map(l => l.file), ['broken.json'])
  assert.deepEqual(listed[0].look, look)
  assert.equal(listed[1].problem, 'This is not valid JSON.')
  assert.equal(await call('PUT', '/api/looks/From%20a%20friend.json', {}), 200)
  assert.equal(saved().look, 'From a friend.json')
  assert.equal(await call('PUT', '/api/looks/broken.json', {}), 400)
  assert.equal(await call('PUT', '/api/looks/missing.json', {}), 404)
  assert.equal(saved().look, 'From a friend.json')
})
test('a look is saved and used, and replaces another only when asked', async () => {
  assert.equal(await call('PUT', '/api/looks/mine.json', { look: { ...look, css: 'body{}' } }), 200)
  assert.deepEqual(JSON.parse(readFileSync(join(looks, 'mine.json'))), look)
  assert.equal(saved().look, 'mine.json')
  assert.equal(await call('PUT', '/api/looks/mine.json', { look: { ...look, size: 'small' } }), 409)
  assert.equal(await call('PUT', '/api/looks/mine.json', { look: { ...look, size: 'small' }, replace: true }), 200)
  assert.equal(JSON.parse(readFileSync(join(looks, 'mine.json'))).size, 'small')
})
test('bad looks are refused', async () => {
  for (const bad of [null, [], { ...look, name: ' ' }, { ...look, colors: null }, { ...look, colors: { ...look.colors, card: 'url(http://x)' } }, { ...look, fonts: { body: 'x;}body{' } }, { ...look, fonts: null }, { ...look, size: 'huge' }])
    assert.equal(await call('PUT', '/api/looks/bad.json', { look: bad }), 400, JSON.stringify(bad))
  for (const file of ['..%2Fstate.json', 'Bad.json', 'bad.css', '.json'])
    assert.equal(await call('PUT', `/api/looks/${file}`, { look }), 400, file)
})
test('choosing a file falls back to zenity', async () => {
  const response = await fetch(`http://127.0.0.1:${PORT}/api/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"image"}' })
  assert.deepEqual(await response.json(), { path: '/picked/--file-selection.png' })
})
test('a second copy explains that the port is taken', async () => {
  const second = spawn(process.execPath, [join(import.meta.dirname, 'server.mjs')], { env: { ...process.env, WIRELORD_PORT: PORT, WIRELORD_DATA: join(dir, 'second'), XDG_CONFIG_HOME: dir, HOME: dir } })
  let said = ''
  second.stderr.on('data', chunk => said += chunk)
  assert.equal(await new Promise(resolve => second.once('close', resolve)), 1)
  assert.match(said, /^Port 4461 is already in use/)
  assert.equal(statSync(join(dir, 'second')).mode & 0o777, 0o700)
})
test('a closed OBS is noticed, so it is looked for again', async () => {
  const response = await fetch(`http://127.0.0.1:${PORT}/events`)
  const { value } = await response.body.getReader().read()
  assert.match(JSON.parse(new TextDecoder().decode(value).slice(6)).obs.problem, /^Open OBS/)
})
