// Builds the demo as 0.1.0 and 0.2.0, then updates one to the other from a stand-in for GitHub: node tests/update.mjs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = path.resolve(import.meta.dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aorta-'))
const file = 'demo-v0.2.0-windows-x64.exe'

async function build(version) {
  const source = path.join(temp, version)
  for (const part of ['workspace.blood', 'aorta', 'demo']) fs.cpSync(path.join(root, part), path.join(source, part), { recursive: true })
  const main = path.join(source, 'demo/main.blood')
  const text = fs.readFileSync(main, 'utf8')
  assert.match(text, /VERSION: str = "[^"]*"/)
  fs.writeFileSync(main, text.replace(/VERSION: str = "[^"]*"/, `VERSION: str = "${version}"`))
  await run('blood', ['build', 'demo.main', '-o', 'demo.exe'], { cwd: source })
  return fs.readFileSync(path.join(source, 'demo.exe'))
}

let release
const server = http.createServer((request, response) => {
  const at = request.url.replace('/Yoggan/aorta/releases', '')
  if (at === '/latest') {
    response.writeHead(302, { location: `${origin}/Yoggan/aorta/releases${release.tag ? `/tag/${release.tag}` : ''}` }).end()
  } else if (at.startsWith(`/download/${release.tag}/`) && release.files[path.basename(at)] !== undefined) {
    response.end(release.files[path.basename(at)])
  } else response.writeHead(404).end()
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sums = (bytes, name = file) => `${sha256(bytes)}  ${name}\n`

try {
  const [before, after] = await Promise.all([build('0.1.0'), build('0.2.0')])
  assert.notEqual(sha256(before), sha256(after))

  let count = 0
  async function update(files, tag = 'v0.2.0', prepare = () => {}) {
    release = { tag, files }
    const folder = path.join(temp, `My App é ${count++}`)
    fs.mkdirSync(folder)
    const exe = path.join(folder, 'demo.exe')
    fs.writeFileSync(exe, before)
    prepare(exe)
    const log = path.join(folder, 'log')
    const env = { ...process.env, AORTA_DEMO_ORIGIN: origin, AORTA_DEMO_LOG: log }
    const result = await run(exe, ['--update'], { env }).catch((error) => error)
    return { exe, log, env, code: result.code ?? 0, text: result.stderr }
  }
  const unchanged = (r) => assert.equal(sha256(fs.readFileSync(r.exe)), sha256(before))

  const good = await update({ [file]: after, 'SHA256SUMS.txt': sums(after) })
  assert.equal(good.code, 0, good.text)
  assert.equal(sha256(fs.readFileSync(good.exe)), sha256(after))
  assert.ok(!fs.existsSync(`${good.exe}.new`))
  for (let i = 0; i < 100 && !fs.existsSync(`${good.log}.0.2.0`); i++) await new Promise((done) => setTimeout(done, 100))
  assert.ok(fs.existsSync(`${good.log}.0.2.0`), 'the new version did not start')
  const again = await run(good.exe, ['--update'], { env: good.env })
  assert.match(again.stderr, /demo 0\.2\.0[\s\S]*up to date/)
  assert.ok(!fs.existsSync(`${good.exe}.old`), 'the old version was not deleted')
  console.log('ok: updates, restarts and cleans up')

  const refused = {
    'a changed file': [{ [file]: Buffer.concat([after, Buffer.from('x')]), 'SHA256SUMS.txt': sums(after) }, /BadChecksum/],
    'a missing file': [{ 'SHA256SUMS.txt': sums(after) }, /Network/],
    'a release without checksums': [{ [file]: after }, /Network/],
    'a release without a Windows build': [{ 'SHA256SUMS.txt': sums(after, 'demo-v0.2.0-linux-x64') }, /NoBuild/],
  }
  for (const [name, [files, error]] of Object.entries(refused)) {
    const r = await update(files)
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, error)
    unchanged(r)
    assert.deepEqual(fs.readdirSync(path.dirname(r.exe)).sort(), ['demo.exe', 'log.0.1.0'])
    console.log(`ok: refuses ${name}`)
  }

  const blocked = await update({ [file]: after, 'SHA256SUMS.txt': sums(after) }, 'v0.2.0', (exe) => fs.mkdirSync(`${exe}.new`))
  assert.equal(blocked.code, 1)
  assert.match(blocked.text, /NotWritable/)
  unchanged(blocked)
  console.log('ok: reports a folder it cannot write to')

  for (const tag of ['v0.1.0', 'v0.0.9', null]) {
    const r = await update({}, tag)
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /up to date/)
    unchanged(r)
  }
  console.log('ok: ignores the same version, an older one and no release')
} finally {
  server.close()
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
