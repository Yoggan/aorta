# Aorta

[![CI](https://github.com/Yoggan/aorta/actions/workflows/ci.yml/badge.svg)](https://github.com/Yoggan/aorta/actions/workflows/ci.yml)

Self-updating [Blood](https://github.com/anomalyco/blood) apps, from GitHub releases.

- **The library** finds a newer release, downloads it, checks it and swaps it in.
- **The workflow** publishes releases the library can read, each time you push.

Windows x64 works today, for apps that are a single `.exe` in a public repository. Linux and macOS are next: until then `aorta.check` fails there with `Unsupported`.

## Update from your app

```sh
blood pkg add github:Yoggan/aorta --tag v0.1.0 --path aorta --caps Env,Fs,Process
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

`check` and `download` wait for the network, so call them off your UI thread. After `install`, stop checking until the new version starts. If several copies of your app update at once, one succeeds and the others get `NotInstalled`. Aorta shows nothing itself: when to check and what to tell the user is up to you. See [the demo](demo/main.blood).

It runs the `curl.exe` that comes with Windows and needs no C code.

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
    runs-on: windows-2025
    env:
      BLOOD_CPU: x86-64 # also run on PCs without AVX2
    steps:
      - uses: actions/checkout@v7
      - uses: Yoggan/aorta/setup-blood@v1
        with:
          version: 0.0.23
      - run: blood test
      - run: blood build -o myapp.exe
      - uses: actions/upload-artifact@v7
        with:
          name: windows-x64
          path: myapp.exe
  publish:
    needs: build
    permissions:
      contents: write
    uses: Yoggan/aorta/.github/workflows/publish.yml@v1
    with:
      name: myapp
      version-file: main.blood
```

- **Push to `main`** to replace the `nightly` prerelease. Apps never update to it.
- **Push a tag** such as `v0.3.0` to publish a release. Change `VERSION` first: a tag that doesn't match it is refused.

## Safety

Downloads use HTTPS, and the checksum catches damaged files. The checksum sits in the same release, so it can't protect against someone who can publish releases in your repository.

## Test

```sh
blood check && blood lint && blood test
node tests/update.mjs # builds two versions of the demo and updates one to the other
```

## License

[MIT](LICENSE)
