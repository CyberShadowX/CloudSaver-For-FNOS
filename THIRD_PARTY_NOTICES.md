# Third-party notices

## Optional NAS browser

The companion Compose file references a pinned [LinuxServer Chromium image](https://docs.linuxserver.io/images/docker-chromium/).
Docker pulls it separately when the operator deploys that optional service. The FPK
and companion ZIP include neither the browser image nor Telegram's client code.
The optional login display receives JPEG stripes from the read-only Selkies
service in that image. No third-party desktop client is bundled in this package.
The extension opens [official Telegram Web K](https://web.telegram.org/k/) in that
browser. Telegram's [terms](https://telegram.org/tos) and [content licensing terms](https://telegram.org/tos/content-licensing) apply.

### Login input

The app and its local browser extension use [TweetNaCl.js](https://github.com/dchest/tweetnacl-js)
1.0.3 to seal input events for the current login view. The unmodified
`nacl-fast.min.js` is bundled with its [license](web-companion/extension/TWEETNACL-LICENSE.txt).
Neither the initial installation nor a login fetches these scripts from a CDN.

## Bundled Python dependencies

Since 1.0.4 the FPK contains the pure-Python (`py3-none-any`) wheels below, unpacked
without modification into `vendor/python/`. They are pinned with full SHA-256 values in
[`vendor/python-wheels.json`](vendor/python-wheels.json) and run with their optional C
extensions disabled. Each package's own license text (and NOTICE file where present) is
shipped in `vendor/python/<package>.dist-info/`.

| Package | Version | License | Wheel SHA-256 |
| --- | --- | --- | --- |
| [aiohappyeyeballs](https://github.com/aio-libs/aiohappyeyeballs) | 2.7.1 | PSF-2.0 | `9243213661e29250…` |
| [aiohttp](https://github.com/aio-libs/aiohttp) | 3.14.5 | Apache-2.0 AND MIT | `efc21a4548928283…` |
| [aiosignal](https://github.com/aio-libs/aiosignal) | 1.4.0 | Apache-2.0 | `053243f8b92b9905…` |
| [attrs](https://github.com/python-attrs/attrs) | 26.1.0 | MIT | `c647aa4a12dfbad9…` |
| [frozenlist](https://github.com/aio-libs/frozenlist) | 1.8.0 | Apache-2.0 | `0c18a16eab41e82c…` |
| [idna](https://github.com/kjd/idna) | 3.21 | BSD-3-Clause | `387ab0bbea1ee7a1…` |
| [multidict](https://github.com/aio-libs/multidict) | 7.2.1 | Apache-2.0 | `08ea94663d9e7c25…` |
| [propcache](https://github.com/aio-libs/propcache) | 0.5.4 | Apache-2.0 | `62c60aec739ed001…` |
| [typing_extensions](https://github.com/python/typing_extensions) | 4.16.0 | PSF-2.0 | `481caa481374e813…` |
| [yarl](https://github.com/aio-libs/yarl) | 1.25.1 | Apache-2.0 | `681c758b0490f9e9…` |
| [Telethon](https://pypi.org/project/Telethon/) | 1.46.0 | MIT | `c56e55e4a1f95fde…` |
| [rsa](https://pypi.org/project/rsa/) | 4.9.1 | Apache-2.0 | `68635866661c6836…` |
| [pyasn1](https://pypi.org/project/pyasn1/) | 0.6.5 | BSD-2-Clause | `4017b0fce125096b…` |
| [segno](https://pypi.org/project/segno/) | 1.6.6 | BSD-3-Clause | `28c7d081ed0cf935…` |
| [python-socks](https://pypi.org/project/python-socks/) | 3.2.2 | Apache-2.0 | `e0d464617bc24fb9…` |

[pyaes 1.6.1](https://pypi.org/project/pyaes/1.6.1/) is distributed as a source
archive (SHA-256 `02c1b1405c38d3c3…`). The packager extracts only its four Python
modules and the MIT license to `vendor/python/pyaes/`. It never runs setup.py.

The optional Telegram integration uses [Telegram's API](https://core.telegram.org/api/terms).
CloudSaver is an unofficial client. Each operator supplies their own application credentials.
The releases do not include any Telegram application ID, API hash or user session.

## Official CloudSaver logo

The blue CS cloud logo belongs to the upstream CloudSaver project:
[jiangrui1994/CloudSaver](https://github.com/jiangrui1994/CloudSaver).

The unmodified SVG in `assets/official-logo.svg` comes from
[`docs/logo.svg` at commit 672cc48ab656973de2675383c966a5336d9de372](https://github.com/jiangrui1994/CloudSaver/blob/672cc48ab656973de2675383c966a5336d9de372/docs/logo.svg).
The PNG and ICO files in `assets/` are size exports of that artwork. Its shape,
colors, transparent background and complete square canvas are preserved.
Source checksums and export details are in `assets/official-logo-source.json`.

The upstream repository distributes this asset under its
[MIT license](https://github.com/jiangrui1994/CloudSaver/blob/672cc48ab656973de2675383c966a5336d9de372/LICENSE),
reproduced below. The CloudSaver For FNOS wrapper has its own `LICENSE` file.

```text
MIT License

Copyright (c) 2024 CloudSaver

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
