# Aorta

[![CI](https://github.com/Yoggan/aorta/actions/workflows/ci.yml/badge.svg)](https://github.com/Yoggan/aorta/actions/workflows/ci.yml)

Self-updating [Blood](https://github.com/anomalyco/blood) apps, from GitHub releases.

- **The library** finds a newer release, downloads it, checks it and swaps it in.
- **The workflow** publishes releases the library can read, each time you push.

It works for apps in a public repository, on:

| System | What your app is |
|---|---|
| Windows x64 | A single `.exe` |
| Linux x64 and arm64 | A single program. Built as below, it needs glibc 2.34 or newer: Ubuntu 22.04, Debian 12 |
| macOS on Apple Silicon | A `.app`, released in a `.dmg`, or a single program |

## Update from your app

```sh
blood pkg add github:Yoggan/aorta --tag v0.2.1 --path aorta --caps Env,Fs,Process
```

```blood
const VERSION: str = "0.3.0"

let app = aorta.App { repo: "you/myapp", name: "myapp", version: VERSION.clone() }
if aorta.check(app)? is .Some(release) {
    let file = aorta.download(release)?
    aorta.install(file)?
    aorta.restart()? // then exit
}
```

| Call | What it does |
|---|---|
| `check` | Returns the latest stable release if it's newer |
| `download` | Saves it next to your program and refuses it if its SHA-256 differs |
| `install` | Swaps it in. The new version runs from the next start |
| `restart` | Starts the new version now, with the same arguments |

`check` and `download` wait for the network, so call them off your UI thread. After `install`, stop checking until the new version starts. If several copies of your app update at once, on Windows one succeeds and the others get `NotInstalled`; elsewhere they all succeed. Aorta shows nothing itself: when to check and what to tell the user is up to you. See [the demo](demo/main.blood).

Your app must be in a folder its user can write to. In `/usr/bin`, Program Files or an AppImage, `download` fails with `NotWritable`.

It runs the system's `curl`, which Windows and macOS include and some Linux systems don't. It needs no C code.

## Publish from GitHub

Add `.github/workflows/release.yml`:

```yaml
name: Release
on:
  push:
    branches: [main]
    tags: ['v*']
permissions:
  contents: read
jobs:
  build:
    strategy:
      matrix:
        include: # remove the systems you don't support
          - { os: windows-2025, name: windows-x64, file: windows-x64.exe }
          - { os: ubuntu-24.04, name: linux-x64, file: linux-x64 }
          - { os: ubuntu-24.04-arm, name: linux-arm64, file: linux-arm64 }
          - { os: macos-15, name: macos-arm64, file: macos-arm64 }
    runs-on: ${{ matrix.os }}
    env:
      BLOOD_CPU: generic # also run on older PCs
    steps:
      - uses: actions/checkout@v7
      - uses: Yoggan/aorta/setup-blood@v2
        with:
          version: 0.0.23
      - run: blood pkg fetch
      - run: blood test
      - run: blood build -o ${{ matrix.file }}
      - uses: actions/upload-artifact@v7
        with:
          name: ${{ matrix.name }}
          path: ${{ matrix.file }}
  publish:
    needs: build
    permissions:
      contents: write
    uses: Yoggan/aorta/.github/workflows/publish.yml@v2
    with:
      name: myapp
      version-file: main.blood
```

- **Push to `main`** to replace the `nightly` prerelease. Apps never update to it.
- **Push a tag** such as `v0.3.0` to publish a release. Change `VERSION` first: a tag that doesn't match it is refused.

Keep the file names as they are: they tell Aorta which system each build is for. Browsers don't keep a program's permission to run, so people who download a Linux build run `chmod +x` on it once. Updates keep it.

### A Mac app

Release a `.app` as `macos-arm64.dmg`. The same file is what people download the first time. After building, on the Mac runner only:

```sh
mkdir -p dmg/MyApp.app/Contents/MacOS
cp Info.plist dmg/MyApp.app/Contents/
mv macos-arm64 dmg/MyApp.app/Contents/MacOS/myapp
codesign --force --sign - dmg/MyApp.app
ln -s /Applications dmg/Applications
hdiutil create -volname MyApp -srcfolder dmg -format UDZO macos-arm64.dmg
```

Then upload `macos-arm64.dmg` instead of `macos-arm64`. Keep the program's name inside the `.app` the same in every release.

`--sign -` signs without an Apple developer account, so macOS blocks the app the first time until its user allows it in System Settings, under Privacy & Security. To avoid that, sign with a Developer ID and notarize the `.dmg`.

## Safety

Downloads use HTTPS, and the checksum catches damaged files. The checksum sits in the same release, so it can't protect against someone who can publish releases in your repository.

## Test

```sh
blood check && blood lint && blood test
node tests/update.mjs # builds two versions of the demo and updates one to the other
```

## License

[MIT](LICENSE)
