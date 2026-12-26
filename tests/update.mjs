// Builds the demo as 0.1.0 and 0.2.0, then updates one to the other from a stand-in for GitHub: node tests/update.mjs
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = path.resolve(import.meta.dirname, '..')
// Blood refuses the ~ of a short Windows path, such as RUNNER~1, in a file:// address.
const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aorta-'))
const system = { win32: 'windows-x64.exe', linux: `linux-${process.arch}`, darwin: `macos-${process.arch}` }[process.platform]
const windows = process.platform === 'win32'
const program = windows ? 'demo.exe' : 'demo'

// Blood is stricter with a library fetched from Git, which is how apps get Aorta, than with one in the same workspace.
const library = path.join(temp, 'library')
fs.cpSync(path.join(root, 'aorta'), path.join(library, 'aorta'), { recursive: true })
const git = async (...args) => (await run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: library })).stdout.trim()
await git('init', '-q')
await git('add', '.')
await git('commit', '-q', '-m', 'test')
const dependency = `name: "aorta", source: .Git { url: "${pathToFileURL(library)}", rev: "${await git('rev-parse', 'HEAD')}", path: "aorta" }`

async function build(version) {
  const source = path.join(temp, version)
  fs.cpSync(path.join(root, 'demo'), source, { recursive: true })
  const manifest = path.join(source, 'package.blood')
  const wanted = fs.readFileSync(manifest, 'utf8')
  assert.match(wanted, /name: "aorta"/)
  fs.writeFileSync(manifest, wanted.replace('name: "aorta"', dependency))
  const main = path.join(source, 'main.blood')
  const text = fs.readFileSync(main, 'utf8')
  assert.match(text, /VERSION: str = "[^"]*"/)
  fs.writeFileSync(main, text.replace(/VERSION: str = "[^"]*"/, `VERSION: str = "${version}"`))
  await run('blood', ['pkg', 'lock'], { cwd: source })
  await run('blood', ['build', 'demo.main', '-o', 'built.exe'], { cwd: source })
  return fs.readFileSync(path.join(source, 'built.exe'))
}

// Puts a program in Demo.app and returns its folder and a .dmg of it.
async function pack(version, bytes) {
  const folder = path.join(temp, `app-${version}`)
  const app = path.join(folder, 'Demo.app')
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
  fs.writeFileSync(path.join(app, 'Contents/MacOS/demo'), bytes, { mode: 0o755 })
  fs.writeFileSync(path.join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>demo</string>
<key>CFBundleIdentifier</key><string>com.example.aorta-demo</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`)
  await run('codesign', ['--force', '--sign', '-', app])
  fs.symlinkSync('/Applications', path.join(folder, 'Applications'))
  const image = path.join(temp, `${version}.dmg`)
  await run('hdiutil', ['create', '-quiet', '-volname', 'Demo', '-srcfolder', folder, '-format', 'UDZO', image])
  // Signing changed the program.
  return { app, signed: fs.readFileSync(path.join(app, 'Contents/MacOS/demo')), image: fs.readFileSync(image) }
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
  else if (release.send && name === release.file) release.send(response, release.files[name])
  else response.end(release.files[name])
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sums = (bytes, name) => `${sha256(bytes)}  ${name}\n`

try {
  const [before, after] = await Promise.all([build('0.1.0'), build('0.2.0')])
  assert.notEqual(sha256(before), sha256(after))
  const cases = {}

  // Adds every case for one kind of app: a single program, or a .app that comes in a .dmg.
  function addCases(kind, { target, inside, before, after, file, asset, place }) {
    const whole = { [file]: asset, 'SHA256SUMS.txt': sums(asset, file) }

    // Puts version 0.1.0 in a new folder, with a release for it to find.
    function setUp(release) {
      const id = releases.push({ tag: 'v0.2.0', file, files: whole, ...release }) - 1
      const folder = path.join(temp, `My App é ${id}`)
      fs.mkdirSync(folder)
      place(folder)
      const exe = path.join(folder, target, inside)
      const log = path.join(folder, 'log')
      const from = `${origin}/${id}${release.renamed ? '/renamed' : ''}`
      return { exe, log, folder, env: { ...process.env, AORTA_DEMO_ORIGIN: from, AORTA_DEMO_LOG: log } }
    }
    async function update({ exe, env }) {
      const result = await run(exe, ['--update'], { env }).catch((error) => error)
      return { code: result.code ?? 0, text: result.stderr }
    }
    const has = (app, bytes) => assert.equal(sha256(fs.readFileSync(app.exe)), sha256(bytes))

    Object.assign(cases, {
      async [`${kind}: updates, restarts and cleans up`]() {
        const app = setUp({})
        const first = await update(app)
        assert.equal(first.code, 0, first.text)
        has(app, after)
        if (!windows) assert.equal(fs.statSync(app.exe).mode & 0o777, 0o755)
        if (inside) await run('codesign', ['--verify', '--strict', path.join(app.folder, target)])
        for (let i = 0; i < 100 && !fs.existsSync(`${app.log}.0.2.0`); i++) await sleep(100)
        assert.ok(fs.existsSync(`${app.log}.0.2.0`), 'the new version did not start')
        const second = await update(app)
        assert.match(second.text, /demo 0\.2\.0[\s\S]*up to date/)
        assert.deepEqual(fs.readdirSync(app.folder).sort(), [target, 'log.0.1.0', 'log.0.2.0'])
      },
      async [`${kind}: follows a renamed repository`]() {
        const app = setUp({ renamed: true })
        const result = await update(app)
        assert.equal(result.code, 0, result.text)
        has(app, after)
      },
      async [`${kind}: deletes abandoned downloads only`]() {
        const app = setUp({ tag: null })
        const ended = spawnSync(process.execPath, ['--version']).pid
        for (const pid of [ended, process.pid]) fs.writeFileSync(path.join(app.folder, `${target}.${pid}.new`), '')
        const result = await update(app)
        assert.equal(result.code, 0, result.text)
        assert.deepEqual(fs.readdirSync(app.folder).sort(), [target, `${target}.${process.pid}.new`, 'log.0.1.0'])
      },
      async [`${kind}: lets two copies update at once`]() {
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
        // The first already replaced the program that the second is still running, which only Windows minds.
        if (windows) assert.match(second.text, /NotInstalled/)
        else assert.equal(second.code, 0, second.text)
        has(app, after)
      },
      async [`${kind}: reports a folder it cannot write to`]() {
        const app = setUp({})
        const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
        if (windows) await run('icacls', [app.folder, '/deny', `${user}:(WD)`])
        else fs.chmodSync(app.folder, 0o555)
        try {
          const result = await update(app)
          assert.equal(result.code, 1, result.text)
          assert.match(result.text, /NotWritable/)
          has(app, before)
        } finally {
          if (windows) await run('icacls', [app.folder, '/remove:d', user])
          else fs.chmodSync(app.folder, 0o755)
        }
      },
    })
    const refused = {
      'a changed file': [{ ...whole, [file]: Buffer.concat([asset, Buffer.from('x')]) }, /BadChecksum/],
      'a missing file': [{ 'SHA256SUMS.txt': sums(asset, file) }, /Network/],
      'a release without checksums': [{ [file]: asset }, /Network/],
      'a release without a build for this system': [{ 'SHA256SUMS.txt': sums(asset, 'demo-v0.2.0-other-x64') }, /NoBuild/],
    }
    if (inside) {
      const broken = Buffer.from('not a disk image')
      refused['a broken disk image'] = [{ [file]: broken, 'SHA256SUMS.txt': sums(broken, file) }, /BadImage/]
    }
    for (const [name, [files, error]] of Object.entries(refused)) {
      cases[`${kind}: refuses ${name}`] = async () => {
        const app = setUp({ files })
        const result = await update(app)
        assert.equal(result.code, 1, result.text)
        assert.match(result.text, error)
        has(app, before)
        assert.deepEqual(fs.readdirSync(app.folder).sort(), [target, 'log.0.1.0'])
      }
    }
    for (const [name, tag] of Object.entries({ 'the same version': 'v0.1.0', 'an older version': 'v0.0.9', 'no release': null })) {
      cases[`${kind}: is up to date with ${name}`] = async () => {
        const app = setUp({ tag })
        const result = await update(app)
        assert.equal(result.code, 0, result.text)
        assert.match(result.text, /up to date/)
        has(app, before)
      }
    }
  }

  addCases('program', {
    target: program,
    inside: '',
    before,
    after,
    file: `demo-v0.2.0-${system}`,
    asset: after,
    place: (folder) => fs.writeFileSync(path.join(folder, program), before, { mode: 0o755 }),
  })
  if (process.platform === 'darwin') {
    const [old, next] = [await pack('0.1.0', before), await pack('0.2.0', after)]
    addCases('.app', {
      target: 'Demo.app',
      inside: 'Contents/MacOS/demo',
      before: old.signed,
      after: next.signed,
      file: `demo-v0.2.0-${system}.dmg`,
      asset: next.image,
      place: (folder) => fs.cpSync(old.app, path.join(folder, 'Demo.app'), { recursive: true }),
    })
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
