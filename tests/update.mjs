// Builds the demo as 0.1.0 and 0.2.0, then updates one to the other from a stand-in for GitHub: node tests/update.mjs
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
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

// Each case has its own release, under its own path, so that they can run at the same time.
const releases = []
const server = http.createServer((request, response) => {
  const [, id, renamed, at] = request.url.match(/^\/(\d+)(\/renamed)?\/Yoggan\/aorta\/releases(\/.*)$/) ?? []
  const release = releases[id]
  const page = `${origin}/${id}/Yoggan/aorta/releases`
  const name = path.basename(at ?? '')
  if (!release) response.writeHead(404).end()
  else if (at === '/latest' && renamed) response.writeHead(301, { location: `${page}/latest` }).end()
  else if (at === '/latest') response.writeHead(302, { location: release.tag ? `${page}/tag/${release.tag}` : page }).end()
  else if (renamed || at !== `/download/${release.tag}/${name}` || release.files[name] === undefined) response.writeHead(404).end()
  else if (release.send && name === file) release.send(response, release.files[name])
  else response.end(release.files[name])
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sums = (bytes, name = file) => `${sha256(bytes)}  ${name}\n`

try {
  const [before, after] = await Promise.all([build('0.1.0'), build('0.2.0')])
  assert.notEqual(sha256(before), sha256(after))
  const whole = { [file]: after, 'SHA256SUMS.txt': sums(after) }

  // Puts version 0.1.0 in a new folder, with a release for it to find.
  function setUp(release) {
    const id = releases.push({ tag: 'v0.2.0', files: whole, ...release }) - 1
    const folder = path.join(temp, `My App é ${id}`)
    fs.mkdirSync(folder)
    const exe = path.join(folder, 'demo.exe')
    fs.writeFileSync(exe, before)
    const log = path.join(folder, 'log')
    const from = `${origin}/${id}${release.renamed ? '/renamed' : ''}`
    return { exe, log, folder, env: { ...process.env, AORTA_DEMO_ORIGIN: from, AORTA_DEMO_LOG: log } }
  }
  async function update({ exe, env }) {
    const result = await run(exe, ['--update'], { env }).catch((error) => error)
    return { code: result.code ?? 0, text: result.stderr }
  }
  const has = (app, bytes) => assert.equal(sha256(fs.readFileSync(app.exe)), sha256(bytes))

  const cases = {
    async 'updates, restarts and cleans up'() {
      const app = setUp({})
      const first = await update(app)
      assert.equal(first.code, 0, first.text)
      has(app, after)
      for (let i = 0; i < 100 && !fs.existsSync(`${app.log}.0.2.0`); i++) await sleep(100)
      assert.ok(fs.existsSync(`${app.log}.0.2.0`), 'the new version did not start')
      const second = await update(app)
      assert.match(second.text, /demo 0\.2\.0[\s\S]*up to date/)
      assert.deepEqual(fs.readdirSync(app.folder).sort(), ['demo.exe', 'log.0.1.0', 'log.0.2.0'])
    },
    async 'follows a renamed repository'() {
      const app = setUp({ renamed: true })
      const result = await update(app)
      assert.equal(result.code, 0, result.text)
      has(app, after)
    },
    async 'deletes abandoned downloads only'() {
      const app = setUp({ tag: null })
      const ended = spawnSync(process.execPath, ['--version']).pid
      for (const pid of [ended, process.pid]) fs.writeFileSync(`${app.exe}.${pid}.new`, '')
      const result = await update(app)
      assert.equal(result.code, 0, result.text)
      assert.deepEqual(fs.readdirSync(app.folder).sort(), ['demo.exe', `demo.exe.${process.pid}.new`, 'log.0.1.0'])
    },
    async 'lets two copies update at once'() {
      // The second download starts while the first is halfway through, and ends after it.
      let started
      const halfway = new Promise((done) => (started = done))
      let count = 0
      const app = setUp({
        async send(response, bytes) {
          if (count++) {
            await sleep(3000)
            return response.end(bytes)
          }
          response.write(bytes.subarray(0, bytes.length / 2))
          started()
          await sleep(1500)
          response.end(bytes.subarray(bytes.length / 2))
        },
      })
      const first = update(app)
      await Promise.race([halfway, first])
      const second = await update(app)
      assert.equal((await first).code, 0, (await first).text)
      // The first already replaced the program that the second is still running.
      assert.match(second.text, /NotInstalled/)
      has(app, after)
    },
    async 'reports a folder it cannot write to'() {
      const app = setUp({})
      const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
      await run('icacls', [app.folder, '/deny', `${user}:(WD)`])
      try {
        const result = await update(app)
        assert.equal(result.code, 1, result.text)
        assert.match(result.text, /NotWritable/)
        has(app, before)
      } finally {
        await run('icacls', [app.folder, '/remove:d', user])
      }
    },
  }
  const refused = {
    'a changed file': [{ ...whole, [file]: Buffer.concat([after, Buffer.from('x')]) }, /BadChecksum/],
    'a missing file': [{ 'SHA256SUMS.txt': sums(after) }, /Network/],
    'a release without checksums': [{ [file]: after }, /Network/],
    'a release without a Windows build': [{ 'SHA256SUMS.txt': sums(after, 'demo-v0.2.0-linux-x64') }, /NoBuild/],
  }
  for (const [name, [files, error]] of Object.entries(refused)) {
    cases[`refuses ${name}`] = async () => {
      const app = setUp({ files })
      const result = await update(app)
      assert.equal(result.code, 1, result.text)
      assert.match(result.text, error)
      has(app, before)
      assert.deepEqual(fs.readdirSync(app.folder).sort(), ['demo.exe', 'log.0.1.0'])
    }
  }
  for (const [name, tag] of Object.entries({ 'the same version': 'v0.1.0', 'an older version': 'v0.0.9', 'no release': null })) {
    cases[`is up to date with ${name}`] = async () => {
      const app = setUp({ tag })
      const result = await update(app)
      assert.equal(result.code, 0, result.text)
      assert.match(result.text, /up to date/)
      has(app, before)
    }
  }

  await Promise.all(Object.entries(cases).map(async ([name, check]) => {
    try {
      await check()
      console.log(`ok: ${name}`)
    } catch (error) {
      console.error(`failed: ${name}\n${error.stack}`)
      process.exitCode = 1
    }
  }))
} finally {
  server.close()
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
