// Wirelord, a patch bay for OBS: typed outputs wired to OBS inputs. Run with: node server.mjs
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'

if (typeof WebSocket === 'undefined') {
  console.error(`Wirelord needs Node 22 or newer. This is Node ${process.versions.node}.`)
  process.exit(1)
}

const PORT = Number(process.env.WIRELORD_PORT || 4460)
// Everything a person makes lives here, away from the app, so an update cannot overwrite it.
const DATA = process.env.WIRELORD_DATA || join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'wirelord')
const STATE = join(DATA, 'state.json'), LOOKS = join(DATA, 'looks')
// Where OBS keeps its settings: installed normally, or as a Flatpak.
const OBS_CONFIGS = [process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), join(homedir(), '.var/app/com.obsproject.Studio/config')]
  .map(folder => join(folder, 'obs-studio/plugin_config/obs-websocket/config.json'))

const TYPES = ['text', 'image', 'sound', 'video', 'web']
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }
const SOUNDS = ['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac']
const VIDEOS = ['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v']
const EXTENSIONS = { image: Object.keys(IMAGES), sound: SOUNDS, video: VIDEOS }

// outputs: id -> {type, name, value, app, edited}
// wires: OBS input id -> output id, or null while an unplugged input still has to be blanked
// types: OBS input id -> type, so an emptied media input stays what it was
// shown: OBS input id -> {value, edited}, to tell when an input last changed
// look: the file in the looks folder that the page uses
const state = { outputs: {}, wires: {}, types: {}, shown: {}, look: 'obs.json' }
try {
  mkdirSync(DATA, { recursive: true, mode: 0o700 })
  // The looks that come with the app are copied once. After that the folder belongs to the person.
  if (!existsSync(LOOKS)) cpSync(join(import.meta.dirname, 'looks'), LOOKS, { recursive: true })
} catch (error) {
  console.error(`Wirelord cannot use its data folder ${DATA}: ${error.message}`)
  process.exit(1)
}
if (existsSync(STATE)) Object.assign(state, JSON.parse(readFileSync(STATE, 'utf8')))
function save() {
  writeFileSync(STATE + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 })
  renameSync(STATE + '.tmp', STATE)
}

class Refused extends Error {
  constructor(status, message) { super(message); this.status = status }
}

// ---- OBS -------------------------------------------------------------

let inputs = []
let obs = { connected: false, problem: 'Looking for OBS' }
let socket = null
let nextRequest = 0
const waiting = new Map()

function request(requestType, requestData = {}) {
  return new Promise((resolve, reject) => {
    if (!obs.connected) return reject(new Error('OBS is not connected'))
    const requestId = String(++nextRequest)
    const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error(requestType + ' timed out')) }, 5000)
    waiting.set(requestId, { resolve, reject, timer })
    socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }))
  })
}

const sha = text => createHash('sha256').update(text).digest('base64')

// With both kinds of OBS installed, try the settings of each in turn until one fits.
let turn = 0, refused = false
function connect() {
  const configs = OBS_CONFIGS.flatMap(file => { try { return [JSON.parse(readFileSync(file, 'utf8'))] } catch { return [] } })
  if (turn >= configs.length) turn = 0
  const config = configs[turn] || {}
  const ws = socket = new WebSocket(`ws://127.0.0.1:${config.server_port || 4455}`)
  ws.onmessage = ({ data }) => {
    const { op, d } = JSON.parse(data)
    if (op === 0) {
      const identify = { rpcVersion: 1, eventSubscriptions: 2 | 4 | 8 | 128 } // config, scenes, inputs, scene items
      if (d.authentication)
        identify.authentication = sha(sha((config.server_password || '') + d.authentication.salt) + d.authentication.challenge)
      ws.send(JSON.stringify({ op: 1, d: identify }))
    } else if (op === 2) {
      obs = { connected: true, problem: '' }
      refused = false
      refresh(true)
    } else if (op === 5) {
      refresh()
    } else if (op === 7) {
      const call = waiting.get(d.requestId)
      if (!call) return
      waiting.delete(d.requestId)
      clearTimeout(call.timer)
      if (d.requestStatus.result) call.resolve(d.responseData)
      else call.reject(new Error(`${d.requestType}: ${d.requestStatus.comment || d.requestStatus.code}`))
    }
  }
  // When OBS is not there, some versions of Node 22 send only an error and never a close.
  let lost = false
  ws.onerror = ws.onclose = ({ code }) => {
    if (lost) return
    lost = true
    for (const call of waiting.values()) { clearTimeout(call.timer); call.reject(new Error('OBS disconnected')) }
    waiting.clear()
    inputs = []
    refused ||= code === 4009
    if (!obs.connected && ++turn < configs.length) return connect()
    obs = { connected: false, problem: refused
      ? 'OBS refused the password. Open Tools > WebSocket Server Settings in OBS and press Apply.'
      : 'Open OBS, then turn on Tools > WebSocket Server Settings > Enable WebSocket server.' }
    refused = false
    publish()
    setTimeout(connect, 2000)
  }
}

function describe(kind, settings, id) {
  if (kind.startsWith('text_')) {
    const file = (settings.from_file && settings.text_file) || (settings.read_from_file && settings.file)
    return { type: 'text', value: file ? `Reads the file ${basename(file)}` : settings.text || '' }
  }
  if (kind === 'image_source') return { type: 'image', value: basename(settings.file || '') }
  if (kind === 'browser_source') return { type: 'web', value: settings.url || '' }
  if (kind === 'ffmpeg_source') {
    const file = settings.local_file || ''
    const type = file ? (SOUNDS.includes(extname(file).toLowerCase()) ? 'sound' : 'video') : state.types[id] || 'video'
    return { type, value: basename(file) }
  }
}

function settingsFor(kind, value) {
  if (kind.startsWith('text_')) return { text: value, [kind.startsWith('text_gdi') ? 'read_from_file' : 'from_file']: false }
  if (kind === 'image_source') return { file: value }
  if (kind === 'browser_source') return { url: value || 'about:blank', is_local_file: false }
  return { local_file: value, is_local_file: true }
}

// Send what the wire says to OBS. A null wire blanks the input once, then lets go of it.
async function apply(id) {
  const input = inputs.find(i => i.id === id)
  if (!input || !(id in state.wires)) return
  const wire = state.wires[id]
  const value = wire === null ? '' : state.outputs[wire].value
  await request('SetInputSettings', { inputUuid: id, inputSettings: settingsFor(input.kind, value) })
  if (wire === null && state.wires[id] === null) { delete state.wires[id]; save() }
}
const applyAll = ids => Promise.all(ids.map(id => apply(id).catch(error => console.error(error.message))))

let timer, reading = false, again = false, applyNext = false
function refresh(thenApply = false) {
  applyNext ||= thenApply
  clearTimeout(timer)
  timer = setTimeout(read, 100)
}
async function read() {
  if (reading) { again = true; return }
  reading = true
  try {
    const scenes = {}
    for (const { sceneName } of (await request('GetSceneList')).scenes.reverse()) {
      const visit = async (call, name) => {
        for (const item of (await request(call, { sceneName: name })).sceneItems) {
          (scenes[item.sourceUuid] ||= new Set()).add(sceneName)
          if (item.isGroup) await visit('GetGroupSceneItemList', item.sourceName)
        }
      }
      await visit('GetSceneItemList', sceneName)
    }
    const found = []
    for (const { inputUuid: id, inputName: name, unversionedInputKind: kind } of (await request('GetInputList')).inputs) {
      const about = describe(kind, {}, id) &&
        describe(kind, (await request('GetInputSettings', { inputUuid: id })).inputSettings, id)
      if (about) found.push({ id, name, kind, scenes: [...scenes[id] || []], ...about })
    }
    const fresh = found.filter(i => !inputs.some(old => old.id === i.id)).map(i => i.id)
    const order = Object.keys(scenes) // sources in the order the scenes use them
    const place = input => (order.indexOf(input.id) + 1) || Infinity
    inputs = found.sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name))
    let changed = false
    for (const i of inputs) {
      const old = state.shown[i.id]
      if (old?.value !== i.value) state.shown[i.id] = { value: i.value, edited: old ? Date.now() : 0 }
      changed ||= state.shown[i.id] !== old || state.types[i.id] !== i.type
      state.types[i.id] = i.type
      i.edited = state.shown[i.id].edited
    }
    if (changed) save()
    publish()
    const ids = applyNext ? Object.keys(state.wires) : fresh
    applyNext = false
    await applyAll(ids)
  } catch (error) {
    // OBS refuses requests while it swaps scene collections, so try again shortly.
    if (obs.connected) { console.error(error.message); setTimeout(refresh, 1000) }
  } finally {
    reading = false
    if (again) { again = false; refresh() }
  }
}

// ---- Outputs and wires -----------------------------------------------

function checkValue(type, value) {
  if (typeof value !== 'string' || value.length > 5000) throw new Refused(400, 'The value must be text of up to 5000 characters.')
  if (!value || type === 'text') return
  if (type === 'web') {
    if (!/^https?:\/\//.test(value) || !URL.canParse(value)) throw new Refused(400, 'Use a full address that starts with http:// or https://.')
    return
  }
  if (!isAbsolute(value) || !statSync(value, { throwIfNoEntry: false })?.isFile()) throw new Refused(400, 'That file does not exist. Use its full path.')
  if (!EXTENSIONS[type].includes(extname(value).toLowerCase())) throw new Refused(400, `That is not a supported ${type} file.`)
}

const wiredTo = id => Object.keys(state.wires).filter(input => state.wires[input] === id)

async function putOutput(id, body) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Refused(400, 'An output id uses lowercase letters, numbers and dashes.')
  const old = Object.hasOwn(state.outputs, id) ? state.outputs[id] : null
  const output = { type: 'text', name: id, value: '', app: '', ...old }
  for (const key of ['type', 'name', 'value', 'app']) if (body[key] !== undefined) output[key] = body[key]
  if (!TYPES.includes(output.type)) throw new Refused(400, `The type must be one of: ${TYPES.join(', ')}.`)
  if (old && old.type !== output.type) throw new Refused(409, 'An output cannot change type.')
  for (const key of ['name', 'app'])
    if (typeof output[key] !== 'string' || output[key].length > 80) throw new Refused(400, `The ${key} must be text of up to 80 characters.`)
  if (!output.name.trim()) throw new Refused(400, 'The name cannot be empty.')
  checkValue(output.type, output.value)
  if (!old || old.value !== output.value || old.name !== output.name) output.edited = Date.now()
  state.outputs[id] = output
  save()
  publish()
  if (old?.value !== output.value) await applyAll(wiredTo(id))
}

function deleteOutput(id) {
  if (!Object.hasOwn(state.outputs, id)) throw new Refused(404, 'There is no such output.')
  if (wiredTo(id).length) throw new Refused(409, 'Unplug its wires first.')
  delete state.outputs[id]
  save()
  publish()
}

async function putWire(input, output) {
  if (!Object.hasOwn(state.types, input)) throw new Refused(404, 'There is no such input.')
  if (output === null) {
    if (!state.wires[input]) return
  } else {
    if (typeof output !== 'string' || !Object.hasOwn(state.outputs, output)) throw new Refused(404, 'There is no such output.')
    if (state.outputs[output].type !== state.types[input])
      throw new Refused(409, `A ${state.outputs[output].type} output does not fit a ${state.types[input]} input.`)
  }
  state.wires[input] = output
  save()
  publish()
  await applyAll([input])
}

// ---- Looks -----------------------------------------------------------

// A look is one JSON file in the looks folder. Files can come from strangers, so only
// these settings get through, and none of them can hold CSS or an address.
const COLORS = ['background', 'card', 'text', 'wire', 'alert']
const SIZES = ['small', 'normal', 'large'], SPACINGS = ['normal', 'compact']
function checkLook(look) {
  const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  if (!plain(look)) throw new Refused(400, 'A look must be a JSON object.')
  const { name, colors, fonts = {}, size = 'normal', spacing = 'normal' } = look
  if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new Refused(400, 'The look needs a name of up to 60 characters.')
  const clean = { name: name.trim(), colors: {}, fonts: {}, size, spacing }
  for (const key of COLORS) {
    if (!/^#[0-9a-f]{6}$/i.test(plain(colors) ? colors[key] : '')) throw new Refused(400, `The ${key} color must look like #1A2B3C.`)
    clean.colors[key] = colors[key].toUpperCase()
  }
  for (const key of ['heading', 'body']) {
    const font = plain(fonts) ? fonts[key] ?? '' : null
    if (typeof font !== 'string' || !/^[\p{L}\p{M}\p{N} ._&'()+-]{0,80}$/u.test(font)) throw new Refused(400, `The ${key} font must be the plain name of a font.`)
    clean.fonts[key] = font.trim()
  }
  if (!SIZES.includes(size)) throw new Refused(400, `The size must be one of: ${SIZES.join(', ')}.`)
  if (!SPACINGS.includes(spacing)) throw new Refused(400, `The spacing must be one of: ${SPACINGS.join(', ')}.`)
  return clean
}

function lookFiles() {
  try { return readdirSync(LOOKS).filter(file => file.toLowerCase().endsWith('.json')).sort() } catch { return [] }
}
function readLook(file) {
  if (!lookFiles().includes(file)) return { file, problem: 'This file is not in the looks folder.' }
  try {
    const path = join(LOOKS, file), about = statSync(path)
    if (!about.isFile() || about.size > 65536) throw new Refused(400, 'This is not a look file.')
    return { file, look: checkLook(JSON.parse(readFileSync(path, 'utf8'))) }
  } catch (error) {
    return { file, problem: error instanceof Refused ? error.message : error instanceof SyntaxError ? 'This is not valid JSON.' : 'This file cannot be read.' }
  }
}

let look = readLook(state.look)
// Read the chosen look again, and tell every page when it is no longer the same.
function refreshLook() {
  const now = readLook(state.look)
  if (JSON.stringify(now) === JSON.stringify(look)) return
  look = now
  publish()
}

// Use a look. When the request holds one, write it to its file first.
function putLook(file, { look: wanted, replace }) {
  const exists = lookFiles().includes(file)
  if (wanted !== undefined) {
    const clean = checkLook(wanted)
    if (!exists && !/^[a-z0-9][a-z0-9-]{0,63}\.json$/.test(file)) throw new Refused(400, 'A look file name uses lowercase letters, numbers and dashes, and ends with .json.')
    if (exists && replace !== true) throw new Refused(409, `There is already a look in ${file}.`)
    const path = join(LOOKS, file)
    try {
      writeFileSync(path + '.tmp', JSON.stringify(clean, null, 2) + '\n')
      renameSync(path + '.tmp', path)
    } catch (error) {
      console.error(error.message)
      throw new Refused(500, `The look could not be saved in ${LOOKS}. Check that the folder exists and can be written to.`)
    }
  } else if (!exists) throw new Refused(404, `${file} is not in the looks folder.`)
  else if (readLook(file).problem) throw new Refused(400, readLook(file).problem)
  state.look = file
  save()
  refreshLook()
}

// Names of the installed fonts. An empty list means they could not be read.
function fonts() {
  const [command, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families.Name']]
    : ['fc-list', ['--format', '%{family[0]}\n']]
  return new Promise(resolve => execFile(command, args, { maxBuffer: 1 << 24, timeout: 10000, windowsHide: true }, (error, stdout) =>
    resolve(error ? [] : [...new Set(stdout.split(/\r?\n/).map(name => name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)))))
}

// ---- Web -------------------------------------------------------------

const listeners = new Set()
const snapshot = () => `data: ${JSON.stringify({
  obs, inputs, wires: state.wires, look,
  outputs: Object.entries(state.outputs).map(([id, output]) => ({ id, ...output })),
})}\n\n`
function publish() {
  const message = snapshot()
  for (const response of listeners) response.write(message)
}

async function readBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Refused(415, 'Send JSON.')
  let text = ''
  request.setEncoding('utf8')
  for await (const chunk of request) if ((text += chunk).length > 65536) throw new Refused(413, 'That is too long.')
  let body
  try { body = JSON.parse(text) } catch { throw new Refused(400, 'That is not valid JSON.') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refused(400, 'Send a JSON object.')
  return body
}

function pick(type) {
  if (!Object.hasOwn(EXTENSIONS, type)) throw new Refused(400, 'Only image, sound and video files can be picked.')
  const files = EXTENSIONS[type].map(e => '*' + e).join(' ')
  const dialogs = [
    ['kdialog', ['--getopenfilename', homedir(), `${type} files (${files})`]],
    ['zenity', ['--file-selection', `--filename=${homedir()}/`, `--file-filter=${type} files | ${files}`]],
  ]
  return new Promise((resolve, reject) => {
    const ask = ([command, args], ...others) => execFile(command, args, (error, stdout) => {
      if (error?.code !== 'ENOENT') resolve({ path: error ? null : stdout.trim() })
      else if (others.length) ask(...others)
      else reject(new Refused(501, 'Choosing a file needs kdialog or zenity, and neither is installed. Paste the full path instead.'))
    })
    ask(...dialogs)
  })
}

async function route(request, response) {
  // Other websites open in the browser must not be able to change the stream.
  const hosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`]
  const { host, origin, 'sec-fetch-site': site = 'none' } = request.headers
  // A link from elsewhere may open the page itself, but nothing behind it.
  const stranger = (origin && origin !== `http://${host}`) || (request.url !== '/' && !['same-origin', 'none'].includes(site))
  if (!hosts.includes(host) || stranger) throw new Refused(403, 'Only this computer can use Wirelord.')
  let area, name, id, extra
  try {
    [, area, name, id, extra] = new URL(request.url, 'http://localhost').pathname.split('/')
    id = decodeURIComponent(id || '')
  } catch { throw new Refused(400, 'That address is not valid.') }
  const at = extra === undefined ? `${request.method} /${area}${name ? '/' + name : ''}${id ? '/:id' : ''}` : ''

  if (at === 'GET /') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'cache-control': 'no-store' })
    return response.end(await readFile(join(import.meta.dirname, 'index.html')))
  }
  if (at === 'GET /events') {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    response.write(snapshot())
    listeners.add(response)
    return response.on('close', () => listeners.delete(response))
  }
  if (at === 'GET /api/preview/:id') {
    const output = Object.hasOwn(state.outputs, id) && state.outputs[id]
    if (!output || output.type !== 'image' || !existsSync(output.value)) throw new Refused(404, 'There is no such image.')
    response.writeHead(200, { 'content-type': IMAGES[extname(output.value).toLowerCase()], 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
    return response.end(await readFile(output.value))
  }
  let result = {}
  if (at === 'PUT /api/outputs/:id') await putOutput(id, await readBody(request))
  else if (at === 'DELETE /api/outputs/:id') deleteOutput(id)
  else if (at === 'GET /api/looks') {
    refreshLook()
    result = { folder: LOOKS, looks: lookFiles().map(readLook) }
  } else if (at === 'PUT /api/looks/:id') putLook(id, await readBody(request))
  else if (at === 'GET /api/fonts') result = await fonts()
  else if (at === 'PUT /api/wires/:id') {
    const { output } = await readBody(request)
    if (output === undefined) throw new Refused(400, 'Send the output id, or null to unplug.')
    await putWire(id, output)
  } else if (at === 'POST /api/pick') result = await pick((await readBody(request)).type)
  else throw new Refused(404, 'Nothing here.')
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(result))
}

http.createServer((request, response) => route(request, response).catch(error => {
  if (!(error instanceof Refused)) console.error(error)
  if (response.headersSent) return response.end()
  response.writeHead(error.status || 500, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error: error instanceof Refused ? error.message : 'Something broke. The Wirelord log has the details.' }))
})).on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. Wirelord may be running already: http://127.0.0.1:${PORT}\nTo use another port, start it with WIRELORD_PORT=4470.`
    : `Wirelord could not start: ${error.message}`)
  process.exit(1)
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Wirelord: http://127.0.0.1:${PORT}`)
  connect()
})
